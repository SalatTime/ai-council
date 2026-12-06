import test from "node:test";
import assert from "node:assert/strict";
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
import { CouncilSessionDurableObject } from "../worker/council-session-do.js";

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

function outcome(stageId) {
  return {
    answer: "answer-" + stageId,
    engine: {
      providerId: "provider-1",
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
  constructor(db) {
    this.db = db;
  }
  exec(query, ...bindings) {
    const normalized = query.trim().toUpperCase();
    if (normalized.startsWith("CREATE") || normalized.startsWith("PRAGMA")) {
      this.db.exec(query);
      return new FakeSqlCursor([], 0);
    }
    const statement = this.db.prepare(query);
    if (normalized.startsWith("SELECT")) {
      return new FakeSqlCursor(statement.all(...bindings), 0);
    }
    const result = statement.run(...bindings);
    return new FakeSqlCursor([], Number(result.changes));
  }
}

function createFakeDurableObjectContext() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: new FakeSqlStorage(db),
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
  };
  return { db, ctx: { storage } };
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

test("Durable Object is disabled by default and exposes no public mutation route", async () => {
  const { db, ctx } = createFakeDurableObjectContext();
  const disabled = new CouncilSessionDurableObject(ctx, {});
  await assert.rejects(disabled.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  }), /COUNCIL_SESSION_DO_DISABLED/);

  const response = await disabled.fetch(new Request("https://do.internal/anything", { method: "POST" }));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "COUNCIL_SESSION_DO_NOT_WIRED" });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM council_session").get().count, 0);

  const enabled = new CouncilSessionDurableObject(ctx, { COUNCIL_SESSION_DO_ENABLED: "true" });
  const created = await enabled.createSession({
    ...AUTH,
    prompt: "public question",
    dataClassification: "PUBLIC",
    idempotencyKey: "create-1",
  });
  assert.equal(created.created, true);
  const before = db.prepare("SELECT COUNT(*) AS count FROM council_session_event").get().count;
  const enabledResponse = await enabled.fetch(new Request("https://do.internal/session-1", { method: "POST" }));
  assert.equal(enabledResponse.status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM council_session_event").get().count, before);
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
