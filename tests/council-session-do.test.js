import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import {
  COUNCIL_SESSION_STAGES,
  CouncilSessionError,
  createCouncilSessionStore,
  initializeCouncilSessionSchema,
  runDispatchedStage,
  sessionObjectKey,
} from "../src/council-session-store.js";
import { DurableObject as DurableObjectBase } from "./cloudflare-workers-stub.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: new URL("./cloudflare-workers-stub.mjs", import.meta.url).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  CouncilSessionDurableObject,
  DO_IDENTITY_MISMATCH,
  DO_IDENTITY_UNAVAILABLE,
  ALARM_ERROR_STATE_KEY,
  ALARM_ERROR_MAX_ATTEMPTS,
  ALARM_ERROR_BASE_DELAY_MS,
  ALARM_ERROR_MAX_DELAY_MS,
} = await import("../worker/council-session-do.js");

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const AUTH = Object.freeze({
  tenantId: "tenant-a",
  subjectId: "subject-1",
  sessionId: "session-1",
});

function createHarness() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(statement) {
      db.exec(statement);
    },
    all(query, ...bindings) {
      return db.prepare(query).all(...bindings).map((row) => ({ ...row }));
    },
    get(query, ...bindings) {
      const row = db.prepare(query).get(...bindings);
      return row ? { ...row } : null;
    },
    run(query, ...bindings) {
      const result = db.prepare(query).run(...bindings);
      return { changes: Number(result.changes) };
    },
  };
  initializeCouncilSessionSchema(sql);

  let inTransaction = false;
  const transaction = (fn) => {
    if (inTransaction) throw new Error("NESTED_TRANSACTION");
    db.exec("BEGIN IMMEDIATE");
    inTransaction = true;
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ }
      throw error;
    } finally {
      inTransaction = false;
    }
  };

  const store = createCouncilSessionStore({
    sql,
    transaction,
    now: () => NOW,
    dispatchLeaseMs: 60_000,
  });
  return { db, sql, transaction, store };
}

function createSession(store, overrides = {}) {
  return store.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    stageIds: COUNCIL_SESSION_STAGES,
    idempotencyKey: "create-1",
    now: NOW,
    ...overrides,
  });
}

function dispatch(store, stageId, overrides = {}) {
  return store.beginDispatch({
    ...AUTH,
    stageId,
    reservationId: "reservation-" + stageId,
    providerId: "provider-1",
    idempotencyKey: "dispatch-" + stageId,
    now: NOW + 1,
    ...overrides,
  });
}

function outcome(stageId, providerId = "provider-1") {
  return {
    answer: "answer-" + stageId,
    engine: {
      providerId,
      modelId: "model-1",
      familyId: "family-1",
    },
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      quotaUnit: "tokens",
      chargedUnits: 15,
    },
  };
}

function complete(store, stageId, overrides = {}) {
  return store.completeDispatch({
    ...AUTH,
    stageId,
    outcome: outcome(stageId),
    idempotencyKey: "complete-" + stageId,
    now: NOW + 2,
    ...overrides,
  });
}

function readAll(store, auth = AUTH) {
  const events = [];
  let afterSeq = 0;
  while (true) {
    const page = store.readEvents({ ...auth, afterSeq, limit: 200 });
    events.push(...page.events);
    if (!page.hasMore) return events;
    afterSeq = page.events[page.events.length - 1].seq;
  }
}

async function runAllStages(store) {
  for (const stageId of COUNCIL_SESSION_STAGES) {
    await runDispatchedStage({
      store,
      ...AUTH,
      stageId,
      reservationId: "reservation-" + stageId,
      providerId: "provider-1",
      runProvider: async () => outcome(stageId),
    });
  }
}

function isCode(code) {
  return (error) => error instanceof CouncilSessionError && error.code === code;
}

class FakeSqlCursor {
  constructor(rows, rowsWritten) {
    this.rows = rows;
    this.rowsWritten = rowsWritten;
  }
  toArray() { return this.rows; }
  [Symbol.iterator]() { return this.rows[Symbol.iterator](); }
}

class FakeSqlStorage {
  constructor(db, { rowsWrittenBias = 0 } = {}) {
    this.db = db;
    // Models SqlStorageCursor.rowsWritten including index writes. The store
    // must never use this value as SQLite changes().
    this.rowsWrittenBias = rowsWrittenBias;
  }
  exec(query, ...bindings) {
    const normalized = query.trim().toUpperCase();
    if (normalized.startsWith("CREATE") || normalized.startsWith("PRAGMA")) {
      this.db.exec(query);
      return new FakeSqlCursor([], 0);
    }
    const statement = this.db.prepare(query);
    if (normalized.startsWith("SELECT") || /\bRETURNING\b/.test(normalized)) {
      const rows = statement.all(...bindings);
      return new FakeSqlCursor(rows, rows.length + this.rowsWrittenBias);
    }
    const result = statement.run(...bindings);
    return new FakeSqlCursor([], Number(result.changes) + this.rowsWrittenBias);
  }
}

function createFakeDurableObjectContext({ rowsWrittenBias = 0, idName } = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map();
  const storage = {
    sql: new FakeSqlStorage(db, { rowsWrittenBias }),
    kv,
    alarmTime: null,
    transactionSync(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ }
        throw error;
      }
    },
    async setAlarm(timestamp) {
      this.alarmTime = timestamp;
    },
    async deleteAlarm() {
      this.alarmTime = null;
    },
    async getAlarm() {
      return this.alarmTime;
    },
    async get(key) {
      return kv.get(key);
    },
    async put(key, value) {
      kv.set(key, value);
    },
    async delete(key) {
      return kv.delete(key);
    },
  };
  const ctx = {
    id: { name: idName ?? sessionObjectKey(AUTH.tenantId, AUTH.sessionId) },
    storage,
  };
  return { db, ctx, kv };
}

function tableNames(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ).all().map((row) => row.name);
}

test("creates a deterministic session event and replays create idempotently", () => {
  const { store } = createHarness();
  const created = createSession(store);
  assert.equal(created.status, "active");
  assert.equal(created.nextSeq, 2);
  assert.equal(created.created, true);

  const events = readAll(store);
  assert.equal(events.length, 1);
  assert.equal(events[0].seq, 1);
  assert.equal(events[0].eventId, "session-1:1");
  assert.equal(events[0].type, "session.created");
  assert.deepEqual(events[0].payload.stageIds, [...COUNCIL_SESSION_STAGES]);
  assert.equal(events[0].payload.stageCount, 4);
  assert.equal(events[0].payload.dataClassification, "PUBLIC");
  assert.match(events[0].payload.promptFingerprint, /^fnv1a64:[0-9a-f]{16}$/);
  assert.equal(JSON.stringify(events).includes("public question"), false);

  const replayed = createSession(store);
  assert.equal(replayed.created, false);
  assert.equal(replayed.replayed, true);
  assert.equal(readAll(store).length, 1);
  assert.throws(() => createSession(store, { idempotencyKey: "create-2" }), isCode("SESSION_ALREADY_EXISTS"));
});

test("persists dispatch intent before the provider and records deterministic event order", async () => {
  const { store } = createHarness();
  createSession(store);
  const providerCalls = [];

  for (const stageId of COUNCIL_SESSION_STAGES) {
    const result = await runDispatchedStage({
      store,
      ...AUTH,
      stageId,
      reservationId: "reservation-" + stageId,
      providerId: "provider-1",
      runProvider: async (input) => {
        const events = readAll(store);
        assert.equal(events[events.length - 1].type, "stage.dispatch.intent");
        assert.equal(events[events.length - 1].payload.stageId, stageId);
        assert.equal(input.stageId, stageId);
        providerCalls.push(stageId);
        return outcome(stageId);
      },
    });
    assert.equal(result.stageId, stageId);
  }

  const events = readAll(store);
  assert.deepEqual(events.map((event) => event.type), [
    "session.created",
    "stage.dispatch.intent", "stage.completed",
    "stage.dispatch.intent", "stage.completed",
    "stage.dispatch.intent", "stage.completed",
    "stage.dispatch.intent", "stage.completed",
    "session.completed",
  ]);
  assert.deepEqual(events.map((event) => event.seq), Array.from({ length: events.length }, (_, index) => index + 1));
  assert.deepEqual(events.map((event) => event.eventId), events.map((event) => "session-1:" + event.seq));
  assert.deepEqual(providerCalls, [...COUNCIL_SESSION_STAGES]);

  const summary = store.getSummary(AUTH);
  assert.equal(summary.status, "completed");
  assert.equal(summary.completedStageCount, 4);
  assert.equal(summary.nextStageId, null);
  assert.equal(JSON.stringify(summary).includes("answer-analysis"), false);
});

test("replays identical events across a new store instance and supports suffix reads", async () => {
  const { sql, transaction, store } = createHarness();
  createSession(store);
  await runAllStages(store);

  const first = readAll(store);
  const replayStore = createCouncilSessionStore({
    sql,
    transaction,
    now: () => NOW + 999_999,
    dispatchLeaseMs: 60_000,
  });
  const second = readAll(replayStore);
  assert.deepEqual(second, first);
  assert.deepEqual(replayStore.getSummary(AUTH), store.getSummary(AUTH));

  const suffix = replayStore.readEvents({ ...AUTH, afterSeq: 3, limit: 2 });
  assert.deepEqual(suffix.events.map((event) => event.seq), [4, 5]);
  assert.equal(suffix.hasMore, true);

  const tail = replayStore.readEvents({ ...AUTH, afterSeq: first[first.length - 1].seq, limit: 10 });
  assert.deepEqual(tail.events, []);
  assert.equal(tail.hasMore, false);
});

test("duplicate dispatch and completion keys return stored results without duplicate events", async () => {
  const { store } = createHarness();
  createSession(store);

  const first = dispatch(store, "analysis");
  const afterDispatch = readAll(store).length;
  const duplicate = dispatch(store, "analysis");
  assert.equal(duplicate.replayed, true);
  assert.equal(duplicate.intentSeq, first.intentSeq);
  assert.equal(readAll(store).length, afterDispatch);
  assert.throws(
    () => dispatch(store, "analysis", { idempotencyKey: "dispatch-other" }),
    isCode("DISPATCH_IN_FLIGHT"),
  );

  const summary = store.getSummary(AUTH);
  assert.equal(summary.pendingIntent.stageId, "analysis");
  assert.equal(summary.pendingIntent.status, "dispatching");

  let replayProviderCalls = 0;
  const replay = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    dispatchIdempotencyKey: "dispatch-analysis",
    runProvider: async () => {
      replayProviderCalls += 1;
      return outcome("analysis");
    },
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.providerCalled, false);
  assert.equal(replayProviderCalls, 0);

  const completed = complete(store, "analysis");
  assert.equal(completed.status, "active");
  const afterComplete = readAll(store).length;
  const duplicateComplete = complete(store, "analysis");
  assert.equal(duplicateComplete.replayed, true);
  assert.equal(readAll(store).length, afterComplete);
  assert.throws(
    () => complete(store, "analysis", { idempotencyKey: "complete-other" }),
    isCode("SESSION_NOT_DISPATCHING"),
  );
});

test("completion with a provider identity different from the dispatch intent is held, not completed", () => {
  const { store } = createHarness();
  createSession(store);
  dispatch(store, "analysis");
  const mismatch = complete(store, "analysis", {
    outcome: outcome("analysis", "provider-2"),
  });

  assert.equal(mismatch.status, "unknown_hold");
  assert.equal(mismatch.held, true);
  assert.equal(mismatch.reason, "usage_or_identity_unverified");
  assert.equal(mismatch.providerId, "provider-1");
  assert.equal(mismatch.reportedProviderId, "provider-2");
  assert.equal(mismatch.completedStageCount, 0);

  const events = readAll(store);
  assert.equal(events.some((event) => event.type === "stage.completed"), false);
  assert.equal(events[events.length - 1].type, "stage.dispatch.unknown");
  assert.equal(events[events.length - 1].payload.providerId, "provider-1");
  assert.equal(events[events.length - 1].payload.reportedProviderId, "provider-2");
  assert.deepEqual(store.getProviderHolds(AUTH), [{
    providerId: "provider-1",
    reason: "usage_or_identity_unverified",
    createdAtMs: NOW + 2,
  }]);
  assert.equal(store.getSummary(AUTH).pendingIntent, null);

  const replay = complete(store, "analysis", {
    outcome: outcome("analysis", "provider-2"),
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.status, "unknown_hold");
  assert.equal(readAll(store).length, events.length);
  assert.equal(store.getProviderHolds(AUTH).length, 1);

  assert.throws(
    () => dispatch(store, "analysis", { idempotencyKey: "dispatch-2", providerId: "provider-2" }),
    isCode("SESSION_UNKNOWN_HOLD_NO_RETRY"),
  );
});

test("runDispatchedStage holds when the provider reports another provider identity", async () => {
  const { store } = createHarness();
  createSession(store);

  const result = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => outcome("analysis", "provider-2"),
  });
  assert.equal(result.status, "unknown_hold");
  assert.equal(result.reason, "usage_or_identity_unverified");
  assert.equal(result.providerId, "provider-1");
  assert.equal(result.reportedProviderId, "provider-2");
  assert.equal(readAll(store).some((event) => event.type === "stage.completed"), false);
});

test("dispatch replay after stage completion returns the stored result without a new event", () => {
  const { store } = createHarness();
  createSession(store);
  const first = dispatch(store, "analysis");
  complete(store, "analysis");
  const before = readAll(store).length;

  const replay = dispatch(store, "analysis");
  assert.equal(replay.replayed, true);
  assert.equal(replay.intentSeq, first.intentSeq);
  assert.equal(readAll(store).length, before);
  assert.equal(store.getSummary(AUTH).status, "active");

  assert.throws(
    () => dispatch(store, "analysis", { providerId: "provider-2" }),
    isCode("IDEMPOTENCY_CONFLICT"),
  );
  assert.throws(
    () => dispatch(store, "analysis", { reservationId: "reservation-other" }),
    isCode("IDEMPOTENCY_CONFLICT"),
  );
  assert.throws(
    () => dispatch(store, "analysis", { idempotencyKey: "dispatch-other" }),
    isCode("STAGE_OUT_OF_ORDER"),
  );
});

test("dispatch replay after unknown_hold returns the stored result without a provider retry", () => {
  const { store } = createHarness();
  createSession(store);
  const first = dispatch(store, "analysis");
  const held = store.markDispatchUnknown({
    ...AUTH,
    stageId: "analysis",
    reason: "provider_outcome_unknown",
    idempotencyKey: "unknown-analysis",
    now: NOW + 2,
  });
  assert.equal(held.status, "unknown_hold");
  const before = readAll(store).length;

  const replay = dispatch(store, "analysis");
  assert.equal(replay.replayed, true);
  assert.equal(replay.intentSeq, first.intentSeq);
  assert.equal(readAll(store).length, before);
  assert.equal(store.getSummary(AUTH).status, "unknown_hold");
  assert.equal(store.getProviderHolds(AUTH).length, 1);
});

test("caller idempotency keys cannot collide with internal alarm bookkeeping", () => {
  const { store } = createHarness();
  createSession(store);
  const due = NOW + 60_000;
  const callerKey = "alarm:session-1:analysis:" + due;
  const intent = dispatch(store, "analysis", {
    idempotencyKey: callerKey,
    now: NOW,
  });
  assert.equal(intent.alarmDueMs, due);

  const fired = store.handleAlarm({ sessionId: AUTH.sessionId, now: due });
  assert.equal(fired.action, "unknown_hold");
  assert.equal(fired.reason, "dispatch_lease_expired");
  assert.equal(store.getSummary(AUTH).status, "unknown_hold");
  assert.equal(store.getProviderHolds(AUTH).length, 1);
  assert.equal(
    readAll(store).filter((event) => event.type === "stage.dispatch.unknown").length,
    1,
  );
});

test("caller idempotency keys cannot use the internal key namespace", () => {
  const { store } = createHarness();
  createSession(store);
  assert.throws(
    () => dispatch(store, "analysis", {
      idempotencyKey: "internal/alarm:session-1:analysis:1",
    }),
    isCode("INVALID_IDEMPOTENCY_KEY"),
  );
});

test("a trusted verifier can reject a model identity mismatch as unknown+hold", async () => {
  const { store } = createHarness();
  createSession(store);

  const result = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => outcome("analysis"),
    validateOutcome: (value) => {
      if (value.engine.modelId !== "expected-model") throw new Error("model mismatch");
      return value;
    },
  });
  assert.equal(result.status, "unknown_hold");
  assert.equal(result.reason, "usage_or_identity_unverified");
  assert.equal(readAll(store).some((event) => event.type === "stage.completed"), false);
});

test("ambiguous provider outcome marks unknown and holds without retry", async () => {
  const { store } = createHarness();
  createSession(store);
  let providerCalls = 0;

  const result = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => {
      providerCalls += 1;
      throw new Error("timeout");
    },
  });
  assert.equal(result.status, "unknown_hold");
  assert.equal(result.held, true);
  assert.equal(result.reason, "provider_outcome_unknown");
  assert.equal(providerCalls, 1);

  assert.deepEqual(store.getProviderHolds(AUTH), [{
    providerId: "provider-1",
    reason: "provider_outcome_unknown",
    createdAtMs: NOW,
  }]);
  const events = readAll(store);
  assert.equal(events[events.length - 1].type, "stage.dispatch.unknown");
  const eventCount = events.length;

  const replay = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => {
      providerCalls += 1;
      return outcome("analysis");
    },
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.providerCalled, false);
  assert.equal(providerCalls, 1);
  assert.equal(readAll(store).length, eventCount);

  await assert.rejects(
    runDispatchedStage({
      store,
      ...AUTH,
      stageId: "analysis",
      reservationId: "reservation-analysis",
      providerId: "provider-1",
      dispatchIdempotencyKey: "dispatch-other",
      runProvider: async () => {
        providerCalls += 1;
        return outcome("analysis");
      },
    }),
    isCode("SESSION_UNKNOWN_HOLD_NO_RETRY"),
  );
  assert.equal(providerCalls, 1);
  assert.equal(readAll(store).length, eventCount);
  assert.throws(
    () => store.resumeSession({ ...AUTH, idempotencyKey: "resume-1" }),
    isCode("SESSION_UNKNOWN_HOLD_MANUAL_INTERVENTION_REQUIRED"),
  );
  const alarm = store.handleAlarm({ sessionId: AUTH.sessionId, now: NOW + 999_999 });
  assert.equal(alarm.action, "noop");
  assert.equal(readAll(store).length, eventCount);
});

test("unverifiable provider outcome marks unknown and holds", async () => {
  const { store } = createHarness();
  createSession(store);

  const result = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => ({
      answer: "unverified",
      engine: { providerId: "provider-1", modelId: "model-1", familyId: "family-1" },
      usage: { inputTokens: -1, outputTokens: 1 },
    }),
  });
  assert.equal(result.status, "unknown_hold");
  assert.equal(result.reason, "usage_or_identity_unverified");
  assert.equal(readAll(store).some((event) => event.type === "stage.completed"), false);
  assert.deepEqual(store.getProviderHolds(AUTH).map((hold) => hold.reason), [
    "usage_or_identity_unverified",
  ]);
});

test("micro-neuron outcomes require explicit resource units", async () => {
  const { store } = createHarness();
  createSession(store);

  const result = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => ({
      answer: "missing units",
      engine: { providerId: "provider-1", modelId: "model-1", familyId: "family-1" },
      usage: { inputTokens: 1, outputTokens: 1, quotaUnit: "micro_neurons" },
    }),
  });
  assert.equal(result.status, "unknown_hold");
  assert.equal(result.reason, "usage_or_identity_unverified");
  assert.equal(readAll(store).some((event) => event.type === "stage.completed"), false);
});

test("recovery before a dispatch intent is safe and never implies a provider call", () => {
  const { store } = createHarness();
  createSession(store);

  const recovered = store.recoverSession({ ...AUTH, now: NOW + 10 });
  assert.equal(recovered.status, "paused_recovery");
  assert.equal(recovered.safeToResume, true);
  assert.equal(recovered.ambiguous, false);
  assert.equal(recovered.providerCallPossible, false);

  const events = readAll(store);
  assert.equal(events[events.length - 1].type, "session.recovery.required");
  assert.equal(store.getProviderHolds(AUTH).length, 0);

  const again = store.recoverSession({ ...AUTH, now: NOW + 20 });
  assert.equal(again.status, "paused_recovery");
  assert.equal(readAll(store).length, events.length);
  assert.throws(() => dispatch(store, "analysis"), isCode("SESSION_RECOVERY_REQUIRED"));

  const resumed = store.resumeSession({ ...AUTH, idempotencyKey: "resume-1", now: NOW + 30 });
  assert.equal(resumed.status, "active");
  assert.equal(resumed.resumed, true);
  assert.equal(readAll(store)[readAll(store).length - 1].type, "session.resumed");
  assert.equal(dispatch(store, "analysis", { now: NOW + 40 }).status, "dispatching");
});

test("recovery after a persisted dispatch intent marks unknown+hold and blocks resume", () => {
  const { store } = createHarness();
  createSession(store);
  dispatch(store, "analysis");

  const recovered = store.recoverSession({ ...AUTH, now: NOW + 10 });
  assert.equal(recovered.status, "unknown_hold");
  assert.equal(recovered.ambiguous, true);
  assert.equal(recovered.safeToResume, false);

  const events = readAll(store);
  assert.equal(events[events.length - 1].type, "stage.dispatch.unknown");
  assert.equal(events[events.length - 1].payload.reason, "crash_after_dispatch_intent");
  assert.deepEqual(store.getProviderHolds(AUTH).map((hold) => hold.reason), [
    "crash_after_dispatch_intent",
  ]);

  const eventCount = events.length;
  const again = store.recoverSession({ ...AUTH, now: NOW + 20 });
  assert.equal(again.status, "unknown_hold");
  assert.equal(readAll(store).length, eventCount);
  assert.throws(
    () => store.beginDispatch({
      ...AUTH,
      stageId: "analysis",
      reservationId: "reservation-2",
      providerId: "provider-2",
      idempotencyKey: "dispatch-2",
    }),
    isCode("SESSION_UNKNOWN_HOLD_NO_RETRY"),
  );
});

test("recovery after completion is a no-op", async () => {
  const { store } = createHarness();
  createSession(store);
  await runAllStages(store);
  const eventCount = readAll(store).length;

  const recovered = store.recoverSession({ ...AUTH, now: NOW + 10 });
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.ambiguous, false);
  assert.equal(readAll(store).length, eventCount);
});

test("alarm delivery reschedules early, marks unknown once, and ignores duplicates", () => {
  const { store } = createHarness();
  createSession(store);
  const intent = dispatch(store, "analysis");
  const before = readAll(store).length;

  const early = store.handleAlarm({ sessionId: AUTH.sessionId, now: intent.alarmDueMs - 1 });
  assert.equal(early.action, "reschedule");
  assert.equal(early.alarmDueMs, intent.alarmDueMs);
  assert.equal(readAll(store).length, before);

  const fired = store.handleAlarm({ sessionId: AUTH.sessionId, now: intent.alarmDueMs });
  assert.equal(fired.action, "unknown_hold");
  assert.equal(fired.status, "unknown_hold");
  assert.equal(fired.reason, "dispatch_lease_expired");
  const after = readAll(store);
  assert.equal(after.length, before + 1);
  assert.equal(after[after.length - 1].type, "stage.dispatch.unknown");
  assert.equal(store.getProviderHolds(AUTH).length, 1);

  const duplicate = store.handleAlarm({
    sessionId: AUTH.sessionId,
    now: intent.alarmDueMs + 1_000,
  });
  assert.equal(duplicate.action, "noop");
  assert.equal(readAll(store).length, after.length);
  assert.equal(store.getProviderHolds(AUTH).length, 1);
});

test("alarm for a completed session is a no-op", async () => {
  const { store } = createHarness();
  createSession(store);
  await runAllStages(store);
  const eventCount = readAll(store).length;

  const result = store.handleAlarm({ sessionId: AUTH.sessionId, now: NOW + 999_999 });
  assert.equal(result.action, "noop");
  assert.equal(result.status, "completed");
  assert.equal(readAll(store).length, eventCount);
});

test("tenant and subject isolation is enforced on every session operation", () => {
  const { store } = createHarness();
  createSession(store);

  const wrongTenant = { ...AUTH, tenantId: "tenant-b" };
  const wrongSubject = { ...AUTH, subjectId: "subject-2" };
  const operations = [
    (auth) => store.getSummary(auth),
    (auth) => store.readEvents(auth),
    (auth) => store.getProviderHolds(auth),
    (auth) => store.beginDispatch({
      ...auth,
      stageId: "analysis",
      reservationId: "reservation-1",
      providerId: "provider-1",
      idempotencyKey: "dispatch-1",
    }),
    (auth) => store.completeDispatch({
      ...auth,
      stageId: "analysis",
      outcome: outcome("analysis"),
      idempotencyKey: "complete-1",
    }),
    (auth) => store.markDispatchUnknown({
      ...auth,
      stageId: "analysis",
      reason: "provider_outcome_unknown",
      idempotencyKey: "unknown-1",
    }),
    (auth) => store.recoverSession(auth),
    (auth) => store.resumeSession({ ...auth, idempotencyKey: "resume-1" }),
  ];

  for (const auth of [wrongTenant, wrongSubject]) {
    for (const operation of operations) {
      assert.throws(() => operation(auth), isCode("SESSION_NOT_FOUND"));
    }
  }

  assert.throws(() => createSession(store, { tenantId: "tenant-b" }), isCode("SESSION_NOT_FOUND"));
  assert.throws(() => createSession(store, { subjectId: "subject-2" }), isCode("SESSION_NOT_FOUND"));
  assert.equal(readAll(store).length, 1);
  assert.notEqual(
    sessionObjectKey("tenant-a", "session-1"),
    sessionObjectKey("tenant-b", "session-1"),
  );
  assert.throws(() => sessionObjectKey("tenant:a", "session-1"), isCode("INVALID_TENANT"));
});

test("a single Durable Object cannot host a second session identity", () => {
  const { store } = createHarness();
  createSession(store);
  assert.throws(
    () => createSession(store, { sessionId: "session-2", idempotencyKey: "create-2" }),
    isCode("SESSION_DO_KEY_MISMATCH"),
  );
});

test("a CAS that matches zero rows fails instead of trusting a write counter", () => {
  const { db, store } = createHarness();
  createSession(store);
  db.exec(
    "CREATE TRIGGER ignore_next_seq BEFORE UPDATE OF next_seq ON council_session " +
    "BEGIN SELECT RAISE(IGNORE); END",
  );

  assert.throws(() => dispatch(store, "analysis"), isCode("EVENT_SEQUENCE_CONFLICT"));
  assert.equal(
    readAll(store).filter((event) => event.type === "stage.dispatch.intent").length,
    0,
  );
  assert.equal(store.getSummary(AUTH).status, "active");
});

test("a failed intent write rolls back and never calls the provider", async () => {
  const { db, store } = createHarness();
  createSession(store);
  db.exec(
    "CREATE TRIGGER fail_intent BEFORE INSERT ON council_session_event " +
    "WHEN NEW.event_type = 'stage.dispatch.intent' " +
    "BEGIN SELECT RAISE(ABORT, 'TEST_INTENT_WRITE_FAILED'); END",
  );

  let providerCalls = 0;
  await assert.rejects(
    runDispatchedStage({
      store,
      ...AUTH,
      stageId: "analysis",
      reservationId: "reservation-analysis",
      providerId: "provider-1",
      runProvider: async () => {
        providerCalls += 1;
        return outcome("analysis");
      },
    }),
    /TEST_INTENT_WRITE_FAILED/,
  );
  assert.equal(providerCalls, 0);
  const summary = store.getSummary(AUTH);
  assert.equal(summary.status, "active");
  assert.equal(summary.pendingIntent, null);
  assert.equal(readAll(store).filter((event) => event.type === "stage.dispatch.intent").length, 0);
  assert.equal(store.getProviderHolds(AUTH).length, 0);

  db.exec("DROP TRIGGER fail_intent");
  const result = await runDispatchedStage({
    store,
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    runProvider: async () => {
      providerCalls += 1;
      return outcome("analysis");
    },
  });
  assert.equal(result.status, "active");
  assert.equal(providerCalls, 1);
});

test("Durable Object refuses RPC when ctx.id.name is not the canonical session key", async () => {
  const { db, ctx } = createFakeDurableObjectContext({
    idName: sessionObjectKey("tenant-b", AUTH.sessionId),
  });
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });

  await assert.rejects(
    durableObject.createSession({
      ...AUTH,
      prompt: "public question",
      dataClassification: "PUBLIC",
      idempotencyKey: "create-1",
    }),
    (error) => error.message === DO_IDENTITY_MISMATCH,
  );
  await assert.rejects(durableObject.getSummary(AUTH), (error) => error.message === DO_IDENTITY_MISMATCH);
  assert.deepEqual(tableNames(db), []);
});

test("Durable Object refuses RPC when its object id has no name", async () => {
  for (const id of [undefined, { name: "" }]) {
    const { db, ctx } = createFakeDurableObjectContext();
    ctx.id = id;
    const durableObject = new CouncilSessionDurableObject(ctx, {
      COUNCIL_SESSION_DO_ENABLED: "true",
    });
    await assert.rejects(
      durableObject.createSession({
        ...AUTH,
        prompt: "public question",
        dataClassification: "PUBLIC",
        idempotencyKey: "create-1",
      }),
      (error) => error.message === DO_IDENTITY_UNAVAILABLE,
    );
    assert.deepEqual(tableNames(db), []);
  }
});

test("Durable Object rejects operations for a different session key", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });

  await assert.rejects(
    durableObject.getSummary({ ...AUTH, sessionId: "session-2" }),
    (error) => error.message === DO_IDENTITY_MISMATCH,
  );
  await assert.rejects(
    durableObject.beginDispatch({
      ...AUTH,
      sessionId: "session-2",
      stageId: "analysis",
      reservationId: "reservation-analysis",
      providerId: "provider-1",
      idempotencyKey: "dispatch-analysis",
    }),
    (error) => error.message === DO_IDENTITY_MISMATCH,
  );
});

test("client-supplied now cannot move the dispatch lease or event clock", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });

  const before = Date.now();
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
    now: 0,
  });
  const intent = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
    now: 0,
  });
  const after = Date.now();

  const leaseMs = 2 * 60 * 1000;
  assert.ok(intent.alarmDueMs >= before + leaseMs, "lease must use server time");
  assert.ok(intent.alarmDueMs <= after + leaseMs, "lease must not use the spoofed time");

  const replay = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
    now: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.alarmDueMs, intent.alarmDueMs);

  await durableObject.completeDispatch({
    ...AUTH,
    stageId: "analysis",
    outcome: outcome("analysis"),
    idempotencyKey: "complete-analysis",
    now: 0,
  });

  const events = (await durableObject.readEvents({ ...AUTH, limit: 200 })).events;
  const created = events.find((event) => event.type === "session.created");
  const completed = events.find((event) => event.type === "stage.completed");
  assert.ok(created.createdAtMs >= before);
  assert.ok(completed.createdAtMs >= before);
  assert.equal(ctx.storage.alarmTime, null);
});

test("CAS success is independent of the rowsWritten billing counter", async () => {
  // rowsWritten can include index writes. A fake that reports 97 extra writes
  // must not make any UPDATE ... RETURNING CAS look like a conflict.
  const { ctx } = createFakeDurableObjectContext({ rowsWrittenBias: 97 });
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });

  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  const completed = await durableObject.completeDispatch({
    ...AUTH,
    stageId: "analysis",
    outcome: outcome("analysis"),
    idempotencyKey: "complete-analysis",
  });

  assert.equal(completed.status, "active");
  assert.equal(completed.completedStageCount, 1);
  const events = (await durableObject.readEvents({ ...AUTH, limit: 200 })).events;
  assert.deepEqual(events.map((event) => event.type), [
    "session.created",
    "stage.dispatch.intent",
    "stage.completed",
  ]);
});

test("alarm reschedules store errors a bounded number of times and records exhaustion", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });

  // A dispatching session with no dispatching intent makes handleAlarm throw
  // RECOVERY_STATE_INCONSISTENT on every delivery.
  db.exec("DELETE FROM council_dispatch_intent");
  db.exec("UPDATE council_session SET alarm_due_ms = 1");
  const before = Date.now();

  for (let attempt = 1; attempt <= ALARM_ERROR_MAX_ATTEMPTS; attempt += 1) {
    await durableObject.alarm();
    assert.ok(ctx.storage.alarmTime > before, `attempt ${attempt} should reschedule`);
    const state = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
    assert.equal(state.attempts, attempt);
    assert.equal(state.exhausted, false);
    assert.equal(state.code, "RECOVERY_STATE_INCONSISTENT");
  }

  await durableObject.alarm();
  assert.equal(ctx.storage.alarmTime, null);
  const exhausted = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
  assert.equal(exhausted.attempts, ALARM_ERROR_MAX_ATTEMPTS + 1);
  assert.equal(exhausted.exhausted, true);
  assert.equal(exhausted.code, "RECOVERY_STATE_INCONSISTENT");

  const row = db.prepare(
    "SELECT status, alarm_due_ms FROM council_session WHERE session_id = ?",
  ).get(AUTH.sessionId);
  assert.equal(row.status, "dispatching");
  assert.equal(row.alarm_due_ms, 1);
});

test("alarm clears the error marker after a successful delivery", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });

  db.exec("DELETE FROM council_dispatch_intent");
  db.exec("UPDATE council_session SET alarm_due_ms = 1");
  await durableObject.alarm();
  assert.ok(await ctx.storage.get(ALARM_ERROR_STATE_KEY));

  db.exec("UPDATE council_session SET status = 'active', alarm_due_ms = NULL");
  await durableObject.alarm();
  assert.equal(await ctx.storage.get(ALARM_ERROR_STATE_KEY), undefined);
  assert.equal(ctx.storage.alarmTime, null);
});

test("alarm refuses to process a session when ctx.id.name does not match", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });

  ctx.id.name = sessionObjectKey("tenant-b", AUTH.sessionId);
  db.exec("UPDATE council_session SET alarm_due_ms = 1");
  const before = Date.now();
  await durableObject.alarm();

  const row = db.prepare(
    "SELECT status FROM council_session WHERE session_id = ?",
  ).get(AUTH.sessionId);
  assert.equal(row.status, "dispatching");
  const state = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
  assert.equal(state.code, DO_IDENTITY_MISMATCH);
  assert.ok(ctx.storage.alarmTime > before);
});

test("alarm retry bound survives a persistently failing deleteAlarm", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });

  // No dispatch is in flight, so the only alarm action is deleteAlarm(). Keep
  // it failing for every delivery. The retry counter must still advance.
  let setAlarmCalls = 0;
  const originalSetAlarm = ctx.storage.setAlarm.bind(ctx.storage);
  ctx.storage.setAlarm = async (timestamp) => {
    setAlarmCalls += 1;
    return originalSetAlarm(timestamp);
  };
  ctx.storage.deleteAlarm = async () => {
    throw new Error("DELETE_ALARM_DOWN");
  };
  ctx.storage.alarmTime = 1;

  for (let attempt = 1; attempt <= ALARM_ERROR_MAX_ATTEMPTS; attempt += 1) {
    await durableObject.alarm();
    const state = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
    assert.equal(state.attempts, attempt);
    assert.equal(state.exhausted, false);
    assert.equal(
      state.nextDueMs - state.atMs,
      Math.min(ALARM_ERROR_BASE_DELAY_MS * 2 ** (attempt - 1), ALARM_ERROR_MAX_DELAY_MS),
    );
  }
  assert.equal(setAlarmCalls, ALARM_ERROR_MAX_ATTEMPTS);

  await durableObject.alarm();
  const exhausted = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
  assert.equal(exhausted.attempts, ALARM_ERROR_MAX_ATTEMPTS + 1);
  assert.equal(exhausted.exhausted, true);
  assert.equal(setAlarmCalls, ALARM_ERROR_MAX_ATTEMPTS, "no new alarm after exhaustion");
});

test("alarm retry bound also applies when no session row exists and deleteAlarm fails", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  ctx.storage.deleteAlarm = async () => {
    throw new Error("DELETE_ALARM_DOWN");
  };
  ctx.storage.alarmTime = 1;

  for (let attempt = 1; attempt <= ALARM_ERROR_MAX_ATTEMPTS; attempt += 1) {
    await durableObject.alarm();
    const state = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
    assert.equal(state.attempts, attempt);
    assert.equal(state.exhausted, false);
  }

  await durableObject.alarm();
  const exhausted = await ctx.storage.get(ALARM_ERROR_STATE_KEY);
  assert.equal(exhausted.attempts, ALARM_ERROR_MAX_ATTEMPTS + 1);
  assert.equal(exhausted.exhausted, true);
});

test("a dispatch resolved through RPC clears the alarm retry marker", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, {
    COUNCIL_SESSION_DO_ENABLED: "true",
  });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });

  // One-shot transient storage failure before handleAlarm runs, so the session
  // stays dispatching and the error marker records an attempt.
  const originalExec = ctx.storage.sql.exec.bind(ctx.storage.sql);
  let failIdentityRead = false;
  ctx.storage.sql.exec = (query, ...bindings) => {
    if (failIdentityRead &&
        query.includes("SELECT session_id, tenant_id, subject_id FROM council_session LIMIT 2")) {
      failIdentityRead = false;
      throw new Error("TRANSIENT_SQL");
    }
    return originalExec(query, ...bindings);
  };

  failIdentityRead = true;
  await durableObject.alarm();
  assert.equal((await ctx.storage.get(ALARM_ERROR_STATE_KEY)).attempts, 1);

  // A late provider result resolves the dispatch through RPC. That ends the
  // alarm incident, so the attempt count must not carry into the next stage.
  await durableObject.completeDispatch({
    ...AUTH,
    stageId: "analysis",
    outcome: outcome("analysis"),
    idempotencyKey: "complete-analysis",
  });
  assert.equal(await ctx.storage.get(ALARM_ERROR_STATE_KEY), undefined);

  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "critique",
    reservationId: "reservation-critique",
    providerId: "provider-1",
    idempotencyKey: "dispatch-critique",
  });
  failIdentityRead = true;
  await durableObject.alarm();
  assert.equal((await ctx.storage.get(ALARM_ERROR_STATE_KEY)).attempts, 1);
});

test("Durable Object is disabled by default and exposes no public mutation route", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  const disabled = new CouncilSessionDurableObject(ctx, {});
  assert.ok(disabled instanceof DurableObjectBase);
  assert.equal(disabled.baseInitialized, true);
  await assert.rejects(disabled.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  }), /COUNCIL_SESSION_DO_DISABLED/);

  const response = await disabled.fetch(new Request("https://do.internal/anything", { method: "POST" }));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "COUNCIL_SESSION_DO_NOT_WIRED" });
  assert.deepEqual(tableNames(db), []);

  const enabled = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  const created = await enabled.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  assert.equal(created.created, true);
  assert.ok(tableNames(db).includes("council_session"));
  const before = db.prepare("SELECT COUNT(*) AS count FROM council_session_event").get().count;
  const enabledResponse = await enabled.fetch(new Request("https://do.internal/session-1", { method: "POST" }));
  assert.equal(enabledResponse.status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM council_session_event").get().count, before);
});

test("a disabled Durable Object alarm does not initialize the schema", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  ctx.storage.alarmTime = 12_345;
  const disabled = new CouncilSessionDurableObject(ctx, {});

  await disabled.alarm();

  assert.equal(ctx.storage.alarmTime, null);
  assert.deepEqual(tableNames(db), []);
});

test("Durable Object alarm marks an ambiguous dispatch once and clears the alarm", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  const intent = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  assert.equal(ctx.storage.alarmTime, intent.alarmDueMs);

  db.exec("UPDATE council_session SET alarm_due_ms = 1");
  await durableObject.alarm();
  let summary = await durableObject.getSummary(AUTH);
  assert.equal(summary.status, "unknown_hold");
  assert.equal((await durableObject.getProviderHolds(AUTH)).length, 1);
  assert.equal(ctx.storage.alarmTime, null);

  await durableObject.alarm();
  summary = await durableObject.getSummary(AUTH);
  assert.equal(summary.status, "unknown_hold");
  assert.equal((await durableObject.getProviderHolds(AUTH)).length, 1);
});

test("Durable Object refuses to return from beginDispatch when the alarm cannot be scheduled", async () => {
  const { ctx } = createFakeDurableObjectContext();
  ctx.storage.setAlarm = async () => {
    throw new Error("ALARM_UNAVAILABLE");
  };
  const durableObject = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await assert.rejects(
    durableObject.beginDispatch({
      ...AUTH,
      stageId: "analysis",
      reservationId: "reservation-analysis",
      providerId: "provider-1",
      idempotencyKey: "dispatch-analysis",
    }),
    /COUNCIL_SESSION_ALARM_SCHEDULE_FAILED/,
  );
  const summary = await durableObject.getSummary(AUTH);
  assert.equal(summary.status, "dispatching");
  assert.equal(summary.pendingIntent.stageId, "analysis");
});

test("Durable Object recovers from an alarm scheduling failure by replaying the dispatch key", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const originalSetAlarm = ctx.storage.setAlarm;
  ctx.storage.setAlarm = async () => {
    throw new Error("ALARM_UNAVAILABLE");
  };
  const durableObject = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });

  await assert.rejects(
    durableObject.beginDispatch({
      ...AUTH,
      stageId: "analysis",
      reservationId: "reservation-analysis",
      providerId: "provider-1",
      idempotencyKey: "dispatch-analysis",
    }),
    /COUNCIL_SESSION_ALARM_SCHEDULE_FAILED/,
  );
  const persisted = await durableObject.getSummary(AUTH);
  assert.equal(persisted.status, "dispatching");

  ctx.storage.setAlarm = originalSetAlarm;
  const replay = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  assert.equal(replay.replayed, true);
  assert.equal(ctx.storage.alarmTime, persisted.alarmDueMs);
  assert.equal((await durableObject.getSummary(AUTH)).status, "dispatching");
});

test("Durable Object does not schedule a stale alarm when a completed dispatch is replayed", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  const intent = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  await durableObject.completeDispatch({
    ...AUTH,
    stageId: "analysis",
    outcome: outcome("analysis"),
    idempotencyKey: "complete-analysis",
  });
  assert.equal(ctx.storage.alarmTime, null);

  const replay = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.intentSeq, intent.intentSeq);
  assert.equal(ctx.storage.alarmTime, null);
  assert.equal((await durableObject.getSummary(AUTH)).status, "active");
});

test("Durable Object does not schedule a stale alarm when a held dispatch is replayed", async () => {
  const { ctx } = createFakeDurableObjectContext();
  const durableObject = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  await durableObject.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  await durableObject.markDispatchUnknown({
    ...AUTH,
    stageId: "analysis",
    reason: "provider_outcome_unknown",
    idempotencyKey: "unknown-analysis",
  });
  assert.equal(ctx.storage.alarmTime, null);

  const replay = await durableObject.beginDispatch({
    ...AUTH,
    stageId: "analysis",
    reservationId: "reservation-analysis",
    providerId: "provider-1",
    idempotencyKey: "dispatch-analysis",
  });
  assert.equal(replay.replayed, true);
  assert.equal(ctx.storage.alarmTime, null);
  assert.equal((await durableObject.getSummary(AUTH)).status, "unknown_hold");
});

test("the prototype is isolated from the live Worker and deployment configs", async () => {
  const worker = await readFile(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.doesNotMatch(worker, /council-session-do|CouncilSessionDurableObject/);

  const durableObject = await readFile(new URL("../worker/council-session-do.js", import.meta.url), "utf8");
  assert.doesNotMatch(
    durableObject,
    /free-only-gateway|provider-adapters|groq-chat-completions-adapter|cloudflare-workers-ai-adapter|d1-quota-ledger|d1-provider-repository/,
  );

  for (const configName of [
    "wrangler.example.toml",
    "wrangler.staging.toml",
    "wrangler.staging.example.toml",
    "wrangler.staging-migrator.toml",
    "wrangler.staging-migrator.example.toml",
  ]) {
    const config = await readFile(new URL("../" + configName, import.meta.url), "utf8");
    assert.doesNotMatch(config, /durable_objects|CouncilSessionDurableObject|COUNCIL_SESSION_DO_ENABLED/);
  }

  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.match(packageJson.scripts.check, /src\/council-session-store\.js/);
  assert.match(packageJson.scripts.check, /worker\/council-session-do\.js/);
});
