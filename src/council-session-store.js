/**
 * Runtime-neutral SQLite state machine for a resumable Council session.
 *
 * This module is intentionally isolated from the live gateway, quota ledger,
 * provider adapters, and Worker entrypoint. It stores only PUBLIC session data
 * and never calls a provider. The caller must persist a dispatch intent before
 * invoking a provider, and must route every ambiguous outcome to
 * markDispatchUnknown.
 */

export const COUNCIL_SESSION_STAGES = Object.freeze([
  "analysis",
  "critique",
  "alternative",
  "answer",
]);

export const COUNCIL_SESSION_STATUS = Object.freeze({
  ACTIVE: "active",
  DISPATCHING: "dispatching",
  UNKNOWN_HOLD: "unknown_hold",
  PAUSED_RECOVERY: "paused_recovery",
  COMPLETED: "completed",
});

const DISPATCH_STATUS = Object.freeze({
  DISPATCHING: "dispatching",
  COMPLETED: "completed",
  UNKNOWN: "unknown",
});

const UNKNOWN_REASONS = new Set([
  "provider_outcome_unknown",
  "provider_timeout_unknown",
  "usage_or_identity_unverified",
  "dispatch_lease_expired",
  "crash_after_dispatch_intent",
]);

const MAX_PROMPT_CHARS = 4_000;
const MAX_ANSWER_CHARS = 5_000;
const MAX_EVENT_PAYLOAD_BYTES = 16 * 1024;
const MAX_EVENTS_PER_READ = 200;
const DEFAULT_DISPATCH_LEASE_MS = 2 * 60 * 1000;
const MAX_DISPATCH_LEASE_MS = 30 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
// IDEMPOTENCY_PATTERN rejects "/", so caller keys cannot pre-empt internal
// alarm or recovery bookkeeping.
const INTERNAL_KEY_PREFIX = "internal/";

export class CouncilSessionError extends Error {
  constructor(code) {
    super(code);
    this.name = "CouncilSessionError";
    this.code = code;
  }
}

function fail(code) {
  throw new CouncilSessionError(code);
}

function requireId(value, code) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) fail(code);
  return value;
}

function requireIdempotencyKey(value) {
  if (typeof value !== "string" || !IDEMPOTENCY_PATTERN.test(value)) {
    fail("INVALID_IDEMPOTENCY_KEY");
  }
  return value;
}

function requirePrompt(value) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > MAX_PROMPT_CHARS) {
    fail("INVALID_PROMPT");
  }
  return value;
}

function requireAnswer(value) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > MAX_ANSWER_CHARS) {
    fail("INVALID_OUTCOME");
  }
  return value;
}

function requireNonNegativeInteger(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail("INVALID_OUTCOME");
  return value;
}

function requirePositiveInteger(value, code) {
  if (!Number.isSafeInteger(value) || value < 1) fail(code);
  return value;
}

function requireString(value, max, code) {
  if (typeof value !== "string" || value.length === 0 || value.length > max) fail(code);
  return value;
}

function resolveNow(value, clock) {
  const resolved = value === undefined ? clock() : value;
  if (!Number.isSafeInteger(resolved) || resolved < 0) fail("INVALID_NOW");
  return resolved;
}

function validateStageIds(value) {
  const stageIds = value === undefined ? COUNCIL_SESSION_STAGES : value;
  if (!Array.isArray(stageIds) || stageIds.length < 1 || stageIds.length > COUNCIL_SESSION_STAGES.length) {
    fail("INVALID_STAGE_IDS");
  }
  const expected = COUNCIL_SESSION_STAGES.slice(0, stageIds.length);
  if (stageIds.length !== expected.length || stageIds.some((stage, index) => stage !== expected[index])) {
    fail("INVALID_STAGE_IDS");
  }
  return [...stageIds];
}

function validateOutcome(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_OUTCOME");
  const answer = requireAnswer(value.answer);
  const engine = value.engine;
  if (!engine || typeof engine !== "object" || Array.isArray(engine)) fail("INVALID_OUTCOME");
  const providerId = requireString(engine.providerId, 128, "INVALID_OUTCOME");
  const modelId = requireString(engine.modelId, 256, "INVALID_OUTCOME");
  const familyId = requireString(engine.familyId, 128, "INVALID_OUTCOME");
  const usage = value.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) fail("INVALID_OUTCOME");
  const inputTokens = requireNonNegativeInteger(usage.inputTokens);
  const outputTokens = requireNonNegativeInteger(usage.outputTokens);
  if (!Number.isSafeInteger(inputTokens + outputTokens)) fail("INVALID_OUTCOME");
  const quotaUnit = usage.quotaUnit ?? "tokens";
  if (quotaUnit !== "tokens" && quotaUnit !== "micro_neurons") fail("INVALID_OUTCOME");
  if (quotaUnit === "micro_neurons" && usage.chargedUnits === undefined) fail("INVALID_OUTCOME");
  const chargedUnits = usage.chargedUnits === undefined
    ? inputTokens + outputTokens
    : requireNonNegativeInteger(usage.chargedUnits);
  if (!Number.isSafeInteger(chargedUnits)) fail("INVALID_OUTCOME");
  return {
    answer,
    engine: { providerId, modelId, familyId },
    usage: { inputTokens, outputTokens, quotaUnit, chargedUnits },
  };
}

function validateUnknownReason(value) {
  if (typeof value !== "string" || !UNKNOWN_REASONS.has(value)) fail("INVALID_UNKNOWN_REASON");
  return value;
}

function promptFingerprint(prompt) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of new TextEncoder().encode(prompt)) {
    hash = ((hash ^ BigInt(byte)) * prime) & mask;
  }
  return "fnv1a64:" + hash.toString(16).padStart(16, "0");
}

function payloadJson(payload) {
  const text = JSON.stringify(payload);
  if (typeof text !== "string") fail("INVALID_EVENT_PAYLOAD");
  if (new TextEncoder().encode(text).byteLength > MAX_EVENT_PAYLOAD_BYTES) {
    fail("EVENT_PAYLOAD_TOO_LARGE");
  }
  return text;
}

function mapEvent(row) {
  return {
    seq: row.seq,
    eventId: row.event_id,
    type: row.event_type,
    payload: JSON.parse(row.payload_json),
    createdAtMs: row.created_at_ms,
  };
}

function summaryFromRow(row) {
  const stageIds = JSON.parse(row.stage_ids_json);
  return {
    sessionId: row.session_id,
    status: row.status,
    stageIds,
    stageCount: row.stage_count,
    completedStageCount: row.completed_stage_count,
    nextStageId: row.completed_stage_count < row.stage_count
      ? stageIds[row.completed_stage_count]
      : null,
    nextSeq: row.next_seq,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    alarmDueMs: row.alarm_due_ms,
    holdReason: row.hold_reason,
    terminalReason: row.terminal_reason,
  };
}

export function councilSessionSchemaStatements() {
  return [
    "CREATE TABLE IF NOT EXISTS council_session (" +
      "session_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, subject_id TEXT NOT NULL, " +
      "status TEXT NOT NULL, stage_ids_json TEXT NOT NULL, stage_count INTEGER NOT NULL, " +
      "completed_stage_count INTEGER NOT NULL DEFAULT 0, next_seq INTEGER NOT NULL DEFAULT 1, " +
      "prompt TEXT NOT NULL, prompt_fingerprint TEXT NOT NULL, data_classification TEXT NOT NULL, " +
      "created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL, terminal_reason TEXT, " +
      "hold_reason TEXT, alarm_due_ms INTEGER, version INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS council_session_event (" +
      "session_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL, " +
      "event_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, " +
      "PRIMARY KEY (session_id, seq), UNIQUE (session_id, event_id))",
    "CREATE TABLE IF NOT EXISTS council_session_command (" +
      "session_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, command_type TEXT NOT NULL, " +
      "result_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, " +
      "PRIMARY KEY (session_id, idempotency_key))",
    "CREATE TABLE IF NOT EXISTS council_dispatch_intent (" +
      "session_id TEXT NOT NULL, stage_id TEXT NOT NULL, status TEXT NOT NULL, " +
      "reservation_id TEXT NOT NULL, provider_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, " +
      "intent_seq INTEGER NOT NULL, outcome_seq INTEGER, created_at_ms INTEGER NOT NULL, " +
      "updated_at_ms INTEGER NOT NULL, PRIMARY KEY (session_id, stage_id), " +
      "UNIQUE (session_id, idempotency_key))",
    "CREATE TABLE IF NOT EXISTS council_provider_hold (" +
      "session_id TEXT NOT NULL, provider_id TEXT NOT NULL, reason TEXT NOT NULL, " +
      "created_at_ms INTEGER NOT NULL, PRIMARY KEY (session_id, provider_id))",
    "CREATE INDEX IF NOT EXISTS idx_council_event_session_seq " +
      "ON council_session_event (session_id, seq)",
  ];
}

export function initializeCouncilSessionSchema(sql) {
  if (!sql || typeof sql.exec !== "function") throw new TypeError("SQL exec interface required.");
  for (const statement of councilSessionSchemaStatements()) sql.exec(statement);
}

export function sessionObjectKey(tenantId, sessionId) {
  requireId(tenantId, "INVALID_TENANT");
  requireId(sessionId, "INVALID_SESSION_ID");
  return "tenant:" + tenantId + ":session:" + sessionId;
}

export function createCouncilSessionStore({
  sql,
  transaction,
  now = () => Date.now(),
  dispatchLeaseMs = DEFAULT_DISPATCH_LEASE_MS,
}) {
  if (!sql || typeof sql.exec !== "function" || typeof sql.get !== "function" ||
      typeof sql.all !== "function" || typeof sql.run !== "function") {
    throw new TypeError("SQLite session store requires exec/get/all/run.");
  }
  if (typeof transaction !== "function") throw new TypeError("SQLite transaction wrapper required.");
  if (typeof now !== "function") throw new TypeError("Clock function required.");
  requirePositiveInteger(dispatchLeaseMs, "INVALID_DISPATCH_LEASE");
  if (dispatchLeaseMs > MAX_DISPATCH_LEASE_MS) fail("INVALID_DISPATCH_LEASE");

  // SqlStorageCursor.rowsWritten is a billing counter and may count index
  // writes, so it is not SQLite changes(). RETURNING makes the matched-row
  // count explicit and the cursor is consumed synchronously here.
  function casUpdate(query, ...bindings) {
    return sql.all(query + " RETURNING 1", ...bindings).length;
  }

  function getSessionRow(sessionId) {
    return sql.get("SELECT * FROM council_session WHERE session_id = ?", sessionId);
  }

  function assertAuthorized(row, tenantId, subjectId) {
    if (!row || row.tenant_id !== tenantId || row.subject_id !== subjectId) {
      fail("SESSION_NOT_FOUND");
    }
    return row;
  }

  function getCommand(sessionId, idempotencyKey) {
    return sql.get(
      "SELECT command_type, result_json FROM council_session_command " +
      "WHERE session_id = ? AND idempotency_key = ?",
      sessionId,
      idempotencyKey,
    );
  }

  function putCommand(sessionId, idempotencyKey, commandType, result, atMs) {
    sql.run(
      "INSERT INTO council_session_command " +
      "(session_id, idempotency_key, command_type, result_json, created_at_ms) " +
      "VALUES (?, ?, ?, ?, ?)",
      sessionId,
      idempotencyKey,
      commandType,
      JSON.stringify(result),
      atMs,
    );
  }

  function getIntent(sessionId, stageId) {
    return sql.get(
      "SELECT * FROM council_dispatch_intent WHERE session_id = ? AND stage_id = ?",
      sessionId,
      stageId,
    );
  }

  function getDispatchingIntent(sessionId) {
    return sql.get(
      "SELECT * FROM council_dispatch_intent WHERE session_id = ? AND status = ? " +
      "ORDER BY intent_seq ASC LIMIT 1",
      sessionId,
      DISPATCH_STATUS.DISPATCHING,
    );
  }

  function appendEvent(row, eventType, payload, atMs) {
    const seq = row.next_seq;
    const eventId = row.session_id + ":" + seq;
    sql.run(
      "INSERT INTO council_session_event " +
      "(session_id, seq, event_id, event_type, payload_json, created_at_ms) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
      row.session_id,
      seq,
      eventId,
      eventType,
      payloadJson(payload),
      atMs,
    );
    const updated = casUpdate(
      "UPDATE council_session SET next_seq = ?, updated_at_ms = ?, version = version + 1 " +
      "WHERE session_id = ? AND next_seq = ?",
      seq + 1,
      atMs,
      row.session_id,
      seq,
    );
    if (updated !== 1) fail("EVENT_SEQUENCE_CONFLICT");
    row.next_seq = seq + 1;
    row.updated_at_ms = atMs;
    return { seq, eventId };
  }

  function markUnknownInternal(row, intent, reason, idempotencyKey, atMs, reportedProviderId = null) {
    const command = getCommand(row.session_id, idempotencyKey);
    if (command) return JSON.parse(command.result_json);

    const seq = row.next_seq;
    const payload = {
      stageId: intent.stage_id,
      providerId: intent.provider_id,
      reason,
    };
    if (reportedProviderId !== null) payload.reportedProviderId = reportedProviderId;
    appendEvent(row, "stage.dispatch.unknown", payload, atMs);
    sql.run(
      "INSERT INTO council_provider_hold (session_id, provider_id, reason, created_at_ms) " +
      "VALUES (?, ?, ?, ?) ON CONFLICT(session_id, provider_id) DO NOTHING",
      row.session_id,
      intent.provider_id,
      reason,
      atMs,
    );
    const intentUpdate = casUpdate(
      "UPDATE council_dispatch_intent SET status = ?, outcome_seq = ?, updated_at_ms = ? " +
      "WHERE session_id = ? AND stage_id = ? AND status = ?",
      DISPATCH_STATUS.UNKNOWN,
      seq,
      atMs,
      row.session_id,
      intent.stage_id,
      DISPATCH_STATUS.DISPATCHING,
    );
    if (intentUpdate !== 1) fail("DISPATCH_UNKNOWN_NOT_APPLIED");
    const sessionUpdate = casUpdate(
      "UPDATE council_session SET status = ?, alarm_due_ms = NULL, hold_reason = ?, " +
      "terminal_reason = ?, updated_at_ms = ?, version = version + 1 WHERE session_id = ?",
      COUNCIL_SESSION_STATUS.UNKNOWN_HOLD,
      reason,
      reason,
      atMs,
      row.session_id,
    );
    if (sessionUpdate !== 1) fail("SESSION_UNKNOWN_NOT_APPLIED");

    const result = {
      ...summaryFromRow(getSessionRow(row.session_id)),
      stageId: intent.stage_id,
      providerId: intent.provider_id,
      reason,
      held: true,
      alreadyUnknown: false,
    };
    if (reportedProviderId !== null) result.reportedProviderId = reportedProviderId;
    putCommand(row.session_id, idempotencyKey, "stage.unknown", result, atMs);
    return result;
  }

  function createSession(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const prompt = requirePrompt(input?.prompt);
    if (input?.dataClassification !== "PUBLIC") fail("INVALID_DATA_CLASSIFICATION");
    const stageIds = validateStageIds(input?.stageIds);
    const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const existing = getSessionRow(sessionId);
      if (existing) {
        assertAuthorized(existing, tenantId, subjectId);
        const command = getCommand(sessionId, idempotencyKey);
        if (command && command.command_type === "session.create") {
          return { ...JSON.parse(command.result_json), created: false, replayed: true };
        }
        fail("SESSION_ALREADY_EXISTS");
      }

      const other = sql.get("SELECT session_id FROM council_session LIMIT 1");
      if (other && other.session_id !== sessionId) fail("SESSION_DO_KEY_MISMATCH");

      sql.run(
        "INSERT INTO council_session " +
        "(session_id, tenant_id, subject_id, status, stage_ids_json, stage_count, " +
        "completed_stage_count, next_seq, prompt, prompt_fingerprint, data_classification, " +
        "created_at_ms, updated_at_ms, terminal_reason, hold_reason, alarm_due_ms, version) " +
        "VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?, 'PUBLIC', ?, ?, NULL, NULL, NULL, 0)",
        sessionId,
        tenantId,
        subjectId,
        COUNCIL_SESSION_STATUS.ACTIVE,
        JSON.stringify(stageIds),
        stageIds.length,
        prompt,
        promptFingerprint(prompt),
        atMs,
        atMs,
      );
      const row = getSessionRow(sessionId);
      appendEvent(row, "session.created", {
        stageIds,
        stageCount: stageIds.length,
        dataClassification: "PUBLIC",
        promptFingerprint: row.prompt_fingerprint,
      }, atMs);
      const result = {
        ...summaryFromRow(getSessionRow(sessionId)),
        created: true,
        replayed: false,
      };
      putCommand(sessionId, idempotencyKey, "session.create", result, atMs);
      return result;
    });
  }

  function getSummary(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);
    const intent = getDispatchingIntent(sessionId);
    return {
      ...summaryFromRow(row),
      pendingIntent: intent
        ? {
          stageId: intent.stage_id,
          status: intent.status,
          intentSeq: intent.intent_seq,
        }
        : null,
    };
  }

  function readEvents(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const afterSeq = input?.afterSeq === undefined ? 0 : input.afterSeq;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) fail("INVALID_AFTER_SEQ");
    const limit = input?.limit === undefined ? 100 : input.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_EVENTS_PER_READ) {
      fail("INVALID_EVENT_LIMIT");
    }
    const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);
    const rows = sql.all(
      "SELECT seq, event_id, event_type, payload_json, created_at_ms " +
      "FROM council_session_event WHERE session_id = ? AND seq > ? " +
      "ORDER BY seq ASC LIMIT ?",
      sessionId,
      afterSeq,
      limit + 1,
    );
    const hasMore = rows.length > limit;
    return {
      sessionId,
      status: row.status,
      nextSeq: row.next_seq,
      completedStageCount: row.completed_stage_count,
      stageCount: row.stage_count,
      events: rows.slice(0, limit).map(mapEvent),
      hasMore,
    };
  }

  function getProviderHolds(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);
    return sql.all(
      "SELECT provider_id, reason, created_at_ms FROM council_provider_hold " +
      "WHERE session_id = ? ORDER BY created_at_ms ASC, provider_id ASC",
      sessionId,
    ).map((row) => ({
      providerId: row.provider_id,
      reason: row.reason,
      createdAtMs: row.created_at_ms,
    }));
  }

  function beginDispatch(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const stageId = requireId(input?.stageId, "INVALID_STAGE_ID");
    const reservationId = requireString(input?.reservationId, 128, "INVALID_RESERVATION_ID");
    const providerId = requireString(input?.providerId, 128, "INVALID_PROVIDER_ID");
    const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);

      // Replay is resolved before state and stage-order checks so a retried
      // command returns its original result after the stage advances or the
      // session enters a hold.
      const command = getCommand(sessionId, idempotencyKey);
      if (command) {
        if (command.command_type !== "stage.dispatch") fail("IDEMPOTENCY_CONFLICT");
        const previous = JSON.parse(command.result_json);
        if (previous.stageId !== stageId ||
            previous.reservationId !== reservationId ||
            previous.providerId !== providerId) {
          fail("IDEMPOTENCY_CONFLICT");
        }
        return { ...previous, replayed: true };
      }

      if (row.status === COUNCIL_SESSION_STATUS.UNKNOWN_HOLD) fail("SESSION_UNKNOWN_HOLD_NO_RETRY");
      if (row.status === COUNCIL_SESSION_STATUS.COMPLETED) fail("SESSION_TERMINAL");
      if (row.status === COUNCIL_SESSION_STATUS.PAUSED_RECOVERY) fail("SESSION_RECOVERY_REQUIRED");
      if (row.status !== COUNCIL_SESSION_STATUS.ACTIVE &&
          row.status !== COUNCIL_SESSION_STATUS.DISPATCHING) {
        fail("SESSION_NOT_ACTIVE");
      }

      const stageIds = JSON.parse(row.stage_ids_json);
      const expectedStageId = stageIds[row.completed_stage_count];
      if (row.status === COUNCIL_SESSION_STATUS.ACTIVE && stageId !== expectedStageId) {
        fail("STAGE_OUT_OF_ORDER");
      }

      if (row.status === COUNCIL_SESSION_STATUS.DISPATCHING) fail("DISPATCH_IN_FLIGHT");

      const existingIntent = getIntent(sessionId, stageId);
      if (existingIntent) fail("DISPATCH_ALREADY_INTENT");

      const intentSeq = row.next_seq;
      sql.run(
        "INSERT INTO council_dispatch_intent " +
        "(session_id, stage_id, status, reservation_id, provider_id, idempotency_key, " +
        "intent_seq, outcome_seq, created_at_ms, updated_at_ms) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
        sessionId,
        stageId,
        DISPATCH_STATUS.DISPATCHING,
        reservationId,
        providerId,
        idempotencyKey,
        intentSeq,
        atMs,
        atMs,
      );
      const event = appendEvent(row, "stage.dispatch.intent", {
        stageId,
        reservationId,
        providerId,
        attempt: 1,
      }, atMs);
      if (event.seq !== intentSeq) fail("EVENT_SEQUENCE_CONFLICT");

      const alarmDueMs = atMs + dispatchLeaseMs;
      const sessionUpdate = casUpdate(
        "UPDATE council_session SET status = ?, alarm_due_ms = ?, updated_at_ms = ?, " +
        "version = version + 1 WHERE session_id = ?",
        COUNCIL_SESSION_STATUS.DISPATCHING,
        alarmDueMs,
        atMs,
        sessionId,
      );
      if (sessionUpdate !== 1) fail("SESSION_DISPATCH_NOT_APPLIED");

      const result = {
        sessionId,
        stageId,
        reservationId,
        providerId,
        intentSeq: event.seq,
        status: COUNCIL_SESSION_STATUS.DISPATCHING,
        alarmDueMs,
        replayed: false,
      };
      putCommand(sessionId, idempotencyKey, "stage.dispatch", result, atMs);
      return result;
    });
  }

  function completeDispatch(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const stageId = requireId(input?.stageId, "INVALID_STAGE_ID");
    const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
    const outcome = validateOutcome(input?.outcome);
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);

      const command = getCommand(sessionId, idempotencyKey);
      if (command) {
        if (command.command_type !== "stage.complete" && command.command_type !== "stage.unknown") {
          fail("IDEMPOTENCY_CONFLICT");
        }
        const previous = JSON.parse(command.result_json);
        if (previous.stageId !== stageId) fail("IDEMPOTENCY_CONFLICT");
        return { ...previous, replayed: true };
      }

      if (row.status !== COUNCIL_SESSION_STATUS.DISPATCHING) fail("SESSION_NOT_DISPATCHING");
      const intent = getIntent(sessionId, stageId);
      if (!intent || intent.status !== DISPATCH_STATUS.DISPATCHING) fail("DISPATCH_NOT_IN_FLIGHT");
      if (outcome.engine.providerId !== intent.provider_id) {
        // A result naming another provider cannot be attributed to the
        // dispatched provider, so hold the provider that may have been called.
        return markUnknownInternal(
          row,
          intent,
          "usage_or_identity_unverified",
          idempotencyKey,
          atMs,
          outcome.engine.providerId,
        );
      }

      const event = appendEvent(row, "stage.completed", {
        stageId,
        answer: outcome.answer,
        engine: outcome.engine,
        usage: outcome.usage,
      }, atMs);
      const intentUpdate = casUpdate(
        "UPDATE council_dispatch_intent SET status = ?, outcome_seq = ?, updated_at_ms = ? " +
        "WHERE session_id = ? AND stage_id = ? AND status = ?",
        DISPATCH_STATUS.COMPLETED,
        event.seq,
        atMs,
        sessionId,
        stageId,
        DISPATCH_STATUS.DISPATCHING,
      );
      if (intentUpdate !== 1) fail("DISPATCH_COMPLETION_NOT_APPLIED");

      const completedStageCount = row.completed_stage_count + 1;
      const finished = completedStageCount >= row.stage_count;
      const sessionUpdate = casUpdate(
        "UPDATE council_session SET status = ?, completed_stage_count = ?, alarm_due_ms = NULL, " +
        "hold_reason = NULL, terminal_reason = ?, updated_at_ms = ?, version = version + 1 " +
        "WHERE session_id = ?",
        finished ? COUNCIL_SESSION_STATUS.COMPLETED : COUNCIL_SESSION_STATUS.ACTIVE,
        completedStageCount,
        finished ? "all_stages_completed" : null,
        atMs,
        sessionId,
      );
      if (sessionUpdate !== 1) fail("SESSION_COMPLETION_NOT_APPLIED");

      if (finished) {
        appendEvent(row, "session.completed", {
          stageCount: row.stage_count,
          providerDiversity: "not_guaranteed",
        }, atMs);
      }

      const result = {
        ...summaryFromRow(getSessionRow(sessionId)),
        stageId,
        replayed: false,
      };
      putCommand(sessionId, idempotencyKey, "stage.complete", result, atMs);
      return result;
    });
  }

  function markDispatchUnknown(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const stageId = requireId(input?.stageId, "INVALID_STAGE_ID");
    const reason = validateUnknownReason(input?.reason);
    const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);

      const command = getCommand(sessionId, idempotencyKey);
      if (command) {
        if (command.command_type !== "stage.unknown") fail("IDEMPOTENCY_CONFLICT");
        return { ...JSON.parse(command.result_json), replayed: true };
      }

      const intent = getIntent(sessionId, stageId);
      if (!intent) fail("DISPATCH_INTENT_NOT_FOUND");
      if (intent.status === DISPATCH_STATUS.UNKNOWN) {
        return {
          ...summaryFromRow(row),
          stageId,
          providerId: intent.provider_id,
          reason: row.hold_reason ?? "unknown_outcome",
          held: true,
          alreadyUnknown: true,
          replayed: false,
        };
      }
      if (intent.status === DISPATCH_STATUS.COMPLETED) fail("DISPATCH_ALREADY_COMPLETED");
      if (row.status !== COUNCIL_SESSION_STATUS.DISPATCHING) fail("SESSION_NOT_DISPATCHING");
      if (intent.status !== DISPATCH_STATUS.DISPATCHING) fail("DISPATCH_NOT_IN_FLIGHT");

      return markUnknownInternal(row, intent, reason, idempotencyKey, atMs);
    });
  }

  function recoverSession(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);

      if (row.status === COUNCIL_SESSION_STATUS.DISPATCHING) {
        const intent = getDispatchingIntent(sessionId);
        if (!intent) fail("RECOVERY_STATE_INCONSISTENT");
        const result = markUnknownInternal(
          row,
          intent,
          "crash_after_dispatch_intent",
          INTERNAL_KEY_PREFIX + "recovery:" + sessionId + ":" + intent.stage_id + ":" + row.next_seq,
          atMs,
        );
        return { ...result, safeToResume: false, ambiguous: true, providerCallPossible: true };
      }

      if (row.status === COUNCIL_SESSION_STATUS.ACTIVE) {
        const intent = getDispatchingIntent(sessionId);
        if (intent) fail("RECOVERY_STATE_INCONSISTENT");
        const recoveryKey = INTERNAL_KEY_PREFIX + "recovery:" + sessionId + ":no-intent:" + row.next_seq;
        const command = getCommand(sessionId, recoveryKey);
        if (command) return JSON.parse(command.result_json);

        const stageIds = JSON.parse(row.stage_ids_json);
        appendEvent(row, "session.recovery.required", {
          reason: "no_dispatch_intent_persisted",
          nextStageId: stageIds[row.completed_stage_count] ?? null,
        }, atMs);
        const sessionUpdate = casUpdate(
          "UPDATE council_session SET status = ?, terminal_reason = ?, alarm_due_ms = NULL, " +
          "updated_at_ms = ?, version = version + 1 WHERE session_id = ?",
          COUNCIL_SESSION_STATUS.PAUSED_RECOVERY,
          "recovery_required_no_dispatch_intent",
          atMs,
          sessionId,
        );
        if (sessionUpdate !== 1) fail("SESSION_RECOVERY_NOT_APPLIED");

        const result = {
          ...summaryFromRow(getSessionRow(sessionId)),
          safeToResume: true,
          ambiguous: false,
          providerCallPossible: false,
        };
        putCommand(sessionId, recoveryKey, "session.recovery", result, atMs);
        return result;
      }

      return {
        ...summaryFromRow(row),
        safeToResume: row.status === COUNCIL_SESSION_STATUS.PAUSED_RECOVERY,
        ambiguous: row.status === COUNCIL_SESSION_STATUS.UNKNOWN_HOLD,
        providerCallPossible: row.status === COUNCIL_SESSION_STATUS.UNKNOWN_HOLD,
      };
    });
  }

  function resumeSession(input) {
    const tenantId = requireId(input?.tenantId, "INVALID_TENANT");
    const subjectId = requireId(input?.subjectId, "INVALID_SUBJECT");
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const row = assertAuthorized(getSessionRow(sessionId), tenantId, subjectId);

      const command = getCommand(sessionId, idempotencyKey);
      if (command) {
        if (command.command_type !== "session.resume") fail("IDEMPOTENCY_CONFLICT");
        return { ...JSON.parse(command.result_json), replayed: true };
      }

      if (row.status === COUNCIL_SESSION_STATUS.UNKNOWN_HOLD) {
        fail("SESSION_UNKNOWN_HOLD_MANUAL_INTERVENTION_REQUIRED");
      }
      if (row.status === COUNCIL_SESSION_STATUS.DISPATCHING) fail("DISPATCH_IN_FLIGHT");
      if (row.status === COUNCIL_SESSION_STATUS.COMPLETED) fail("SESSION_TERMINAL");
      if (row.status === COUNCIL_SESSION_STATUS.ACTIVE) {
        if (getDispatchingIntent(sessionId)) fail("RESUME_BLOCKED_BY_DISPATCH_INTENT");
        return {
          ...summaryFromRow(row),
          resumed: false,
          alreadyActive: true,
          replayed: false,
        };
      }
      if (row.status !== COUNCIL_SESSION_STATUS.PAUSED_RECOVERY) fail("SESSION_NOT_RESUMABLE");

      const intent = getDispatchingIntent(sessionId);
      if (intent) fail("RESUME_BLOCKED_BY_DISPATCH_INTENT");

      appendEvent(row, "session.resumed", {
        resumedFrom: COUNCIL_SESSION_STATUS.PAUSED_RECOVERY,
      }, atMs);
      const sessionUpdate = casUpdate(
        "UPDATE council_session SET status = ?, terminal_reason = NULL, alarm_due_ms = NULL, " +
        "updated_at_ms = ?, version = version + 1 WHERE session_id = ?",
        COUNCIL_SESSION_STATUS.ACTIVE,
        atMs,
        sessionId,
      );
      if (sessionUpdate !== 1) fail("SESSION_RESUME_NOT_APPLIED");

      const result = {
        ...summaryFromRow(getSessionRow(sessionId)),
        resumed: true,
        alreadyActive: false,
        replayed: false,
      };
      putCommand(sessionId, idempotencyKey, "session.resume", result, atMs);
      return result;
    });
  }

  function handleAlarm(input) {
    const sessionId = requireId(input?.sessionId, "INVALID_SESSION_ID");
    const atMs = resolveNow(input?.now, now);

    return transaction(() => {
      const row = getSessionRow(sessionId);
      if (!row) return { action: "noop", reason: "session_not_found" };

      if (row.status === COUNCIL_SESSION_STATUS.DISPATCHING) {
        const dueMs = row.alarm_due_ms ?? atMs;
        if (atMs < dueMs) {
          return { action: "reschedule", status: row.status, alarmDueMs: dueMs };
        }
        const intent = getDispatchingIntent(sessionId);
        if (!intent) fail("RECOVERY_STATE_INCONSISTENT");
        const result = markUnknownInternal(
          row,
          intent,
          "dispatch_lease_expired",
          INTERNAL_KEY_PREFIX + "alarm:" + sessionId + ":" + intent.stage_id + ":" + dueMs,
          atMs,
        );
        return { action: "unknown_hold", ...result };
      }

      if (row.alarm_due_ms !== null) {
        sql.run(
          "UPDATE council_session SET alarm_due_ms = NULL, updated_at_ms = ?, " +
          "version = version + 1 WHERE session_id = ?",
          atMs,
          sessionId,
        );
      }
      return { action: "noop", status: row.status, reason: "not_dispatching" };
    });
  }

  function getSessionIdentity() {
    const rows = sql.all(
      "SELECT session_id, tenant_id, subject_id FROM council_session LIMIT 2",
    );
    if (rows.length === 0) return null;
    if (rows.length > 1) fail("MULTIPLE_SESSIONS_IN_DO");
    return {
      sessionId: rows[0].session_id,
      tenantId: rows[0].tenant_id,
      subjectId: rows[0].subject_id,
    };
  }

  return {
    createSession,
    getSummary,
    readEvents,
    getProviderHolds,
    beginDispatch,
    completeDispatch,
    markDispatchUnknown,
    recoverSession,
    resumeSession,
    handleAlarm,
    getSessionIdentity,
  };
}

/**
 * Demonstrates the dispatch boundary without importing or enabling a provider.
 *
 * The provider function is called only after beginDispatch has committed. Any
 * provider error or unverifiable outcome is converted to unknown+hold and is
 * never retried.
 */
export async function runDispatchedStage({
  store,
  tenantId,
  subjectId,
  sessionId,
  stageId,
  reservationId,
  providerId,
  dispatchIdempotencyKey,
  completionIdempotencyKey,
  unknownIdempotencyKey,
  runProvider,
  validateOutcome,
}) {
  if (!store || typeof store.beginDispatch !== "function") {
    throw new TypeError("A Council session store is required.");
  }
  if (typeof runProvider !== "function") throw new TypeError("A provider function is required.");

  const dispatchKey = dispatchIdempotencyKey ?? "dispatch:" + sessionId + ":" + stageId;
  const completionKey = completionIdempotencyKey ?? "complete:" + sessionId + ":" + stageId;
  const unknownKey = unknownIdempotencyKey ?? "unknown:" + sessionId + ":" + stageId;

  const intent = store.beginDispatch({
    tenantId,
    subjectId,
    sessionId,
    stageId,
    reservationId,
    providerId,
    idempotencyKey: dispatchKey,
  });

  if (intent.replayed === true) {
    // A duplicate dispatch command must never invoke the provider again. The
    // caller can read the event log to observe the original outcome.
    return {
      status: intent.status,
      stageId,
      reservationId,
      providerId,
      intentSeq: intent.intentSeq,
      alarmDueMs: intent.alarmDueMs,
      replayed: true,
      providerCalled: false,
    };
  }

  let outcome;
  try {
    outcome = await runProvider({
      tenantId,
      subjectId,
      sessionId,
      stageId,
      reservationId,
      providerId,
      intentSeq: intent.intentSeq,
    });
  } catch {
    return store.markDispatchUnknown({
      tenantId,
      subjectId,
      sessionId,
      stageId,
      reason: "provider_outcome_unknown",
      idempotencyKey: unknownKey,
    });
  }

  try {
    const verified = typeof validateOutcome === "function" ? validateOutcome(outcome) : outcome;
    return store.completeDispatch({
      tenantId,
      subjectId,
      sessionId,
      stageId,
      outcome: verified,
      idempotencyKey: completionKey,
    });
  } catch {
    return store.markDispatchUnknown({
      tenantId,
      subjectId,
      sessionId,
      stageId,
      reason: "usage_or_identity_unverified",
      idempotencyKey: unknownKey,
    });
  }
}
