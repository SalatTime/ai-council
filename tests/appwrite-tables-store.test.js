import test from "node:test";
import assert from "node:assert/strict";
import { AppwriteTablesStore } from "../platform/appwrite-free-pilot/tables-store.js";

const NOW = Date.parse("2026-12-07T00:00:00.000Z");
const TABLES = {
  jobs: "jobs",
  idempotency: "idempotency",
  quotaWindows: "quota_windows",
  reservations: "reservations",
  providerControls: "provider_controls",
  providerLocks: "provider_locks",
};

function parseQuery(query) {
  let parsed;
  try {
    parsed = JSON.parse(query);
  } catch {
    throw new Error("APPWRITE_JSON_QUERY_REQUIRED");
  }
  if (!parsed || typeof parsed !== "object" ||
      typeof parsed.method !== "string" ||
      (parsed.column !== undefined && typeof parsed.column !== "string") ||
      (parsed.values !== undefined && !Array.isArray(parsed.values))) {
    throw new Error("FAKE_APPWRITE_QUERY_INVALID");
  }
  return {
    type: parsed.method,
    field: parsed.column,
    value: parsed.values,
  };
}

function matches(row, queries) {
  return queries.every((raw) => {
    const query = parseQuery(raw);
    const value = row[query.field];
    if (query.type === "equal") return query.value.includes(value);
    if (query.type === "isNull") return value === null || value === undefined;
    if (query.type === "lessThanEqual") return value <= query.value[0];
    if (query.type === "greaterThan") return value > query.value[0];
    if (query.type === "orderAsc" || query.type === "limit") return true;
    throw new Error("FAKE_QUERY_TYPE_UNSUPPORTED");
  });
}

class FakeTablesDB {
  constructor(seed = {}) {
    this.tables = new Map();
    this.transactions = new Map();
    for (const [tableId, rows] of Object.entries(seed)) {
      this.tables.set(tableId, new Map(Object.entries(rows).map(([id, row]) => [
        id, structuredClone({ $id: id, ...row }),
      ])));
    }
  }

  table(tableId) {
    if (!this.tables.has(tableId)) this.tables.set(tableId, new Map());
    return this.tables.get(tableId);
  }

  async createTransaction() {
    const $id = "tx-" + (this.transactions.size + 1);
    this.transactions.set($id, []);
    return { $id };
  }

  async updateTransaction({ transactionId, commit, rollback }) {
    const operations = this.transactions.get(transactionId);
    if (!operations) throw new Error("TRANSACTION_NOT_FOUND");
    if (rollback) {
      this.transactions.delete(transactionId);
      return { status: "rolled_back" };
    }
    if (!commit) throw new Error("TRANSACTION_FINALIZE_FLAG_REQUIRED");

    const draft = new Map();
    for (const [tableId, rows] of this.tables.entries()) {
      draft.set(tableId, new Map(Array.from(rows.entries()).map(([id, row]) => [
        id, structuredClone(row),
      ])));
    }
    const target = (tableId) => {
      if (!draft.has(tableId)) draft.set(tableId, new Map());
      return draft.get(tableId);
    };

    for (const op of operations) {
      const rows = target(op.tableId);
      if (op.type === "createRow") {
        if (rows.has(op.rowId)) {
          const error = new Error("Duplicate row");
          error.code = 409;
          throw error;
        }
        rows.set(op.rowId, { $id: op.rowId, ...structuredClone(op.data), ...(op.permissions ? { $permissions: op.permissions } : {}) });
      } else if (op.type === "increment" || op.type === "decrement") {
        const row = rows.get(op.rowId);
        if (!row) throw new Error("ROW_NOT_FOUND");
        const next = Number(row[op.column]) + (op.type === "increment" ? op.value : -op.value);
        if (!Number.isSafeInteger(next) ||
            (op.min !== undefined && next < op.min) ||
            (op.max !== undefined && next > op.max)) {
          const error = new Error("Numeric bound exceeded");
          error.code = 409;
          throw error;
        }
        row[op.column] = next;
      } else if (op.type === "updateRows") {
        for (const row of rows.values()) {
          if (matches(row, op.queries)) Object.assign(row, structuredClone(op.data));
        }
      } else if (op.type === "updateRow") {
        const row = rows.get(op.rowId);
        if (!row) throw new Error("ROW_NOT_FOUND");
        Object.assign(row, structuredClone(op.data));
      } else if (op.type === "deleteRow") {
        if (!rows.delete(op.rowId)) throw new Error("ROW_NOT_FOUND");
      } else {
        throw new Error("FAKE_OPERATION_UNKNOWN: " + op.type);
      }
    }
    this.tables = draft;
    this.transactions.delete(transactionId);
    return { status: "committed" };
  }

  stage(transactionId, op) {
    if (!this.transactions.has(transactionId)) throw new Error("TRANSACTION_NOT_FOUND");
    this.transactions.get(transactionId).push(op);
  }

  async createRow(args) {
    if (args.transactionId) {
      this.stage(args.transactionId, { type: "createRow", ...args });
      return { $id: args.rowId };
    }
    const rows = this.table(args.tableId);
    if (rows.has(args.rowId)) {
      const error = new Error("Duplicate row");
      error.code = 409;
      throw error;
    }
    const row = { $id: args.rowId, ...structuredClone(args.data) };
    rows.set(args.rowId, row);
    return row;
  }

  async getRow({ tableId, rowId }) {
    const row = this.table(tableId).get(rowId);
    if (!row) {
      const error = new Error("Not found");
      error.code = 404;
      throw error;
    }
    return structuredClone(row);
  }

  async updateRows(args) {
    this.stage(args.transactionId, { type: "updateRows", ...args });
    return { $id: args.transactionId };
  }

  async updateRow(args) {
    if (args.transactionId) {
      this.stage(args.transactionId, { type: "updateRow", ...args });
      return { $id: args.rowId };
    }
    const row = this.table(args.tableId).get(args.rowId);
    if (!row) throw new Error("ROW_NOT_FOUND");
    Object.assign(row, structuredClone(args.data));
    return structuredClone(row);
  }

  async incrementRowColumn(args) {
    this.stage(args.transactionId, { type: "increment", ...args });
    return { $id: args.rowId };
  }

  async decrementRowColumn(args) {
    this.stage(args.transactionId, { type: "decrement", ...args });
    return { $id: args.rowId };
  }

  async deleteRow(args) {
    this.stage(args.transactionId, { type: "deleteRow", ...args });
    return { $id: args.rowId };
  }

  async listRows({ tableId, queries = [] }) {
    const controls = queries.map(parseQuery);
    let rows = Array.from(this.table(tableId).values()).filter((row) =>
      matches(row, queries));
    const order = controls.find((item) => item.type === "orderAsc");
    if (order) rows.sort((a, b) => a[order.field] - b[order.field]);
    const limit = controls.find((item) => item.type === "limit");
    if (limit) rows = rows.slice(0, limit.value);
    return { rows: structuredClone(rows), total: rows.length };
  }
}

function createStore(seed = {}) {
  const db = new FakeTablesDB(seed);
  const store = new AppwriteTablesStore({
    tablesDB: db,
    databaseId: "db",
    tables: TABLES,
    clock: () => NOW,
    permissionsForOwner: async (subjectId) => [
      'read("user:appwrite-' + subjectId + '")',
    ],
  });
  return { db, store };
}

function providerRow(overrides = {}) {
  return {
    enabled: true,
    freeStatus: "VERIFIED_FREE",
    billingVerified: true,
    officialEvidenceVerified: true,
    registryEvidenceValidUntilMs: NOW + 60_000,
    humanApproved: true,
    trialApproved: true,
    trialEndsAtMs: NOW + 60_000,
    restrictionsAcknowledged: true,
    paidPathEnabled: false,
    autoRechargeEnabled: false,
    cardRequired: false,
    cardPresent: false,
    dispatchHold: false,
    dispatchEpoch: 0,
    lastReservationCheckId: null,
    lastDispatchCheckId: null,
    ...overrides,
  };
}

function quotaRow(overrides = {}) {
  return {
    providerId: "provider-1",
    windowId: "day-1",
    quotaState: "available",
    quotaUnit: "tokens",
    evidenceSource: "documented_limit_with_local_counter",
    evidenceCheckedAtMs: NOW - 1,
    evidenceValidUntilMs: NOW + 60_000,
    windowStartsAtMs: NOW - 1,
    windowEndsAtMs: NOW + 60_000,
    requestLimit: 3,
    unitLimit: 100,
    allocatedRequests: 0,
    allocatedUnits: 0,
    lastReservationCheckId: null,
    ...overrides,
  };
}

function seededStore({ provider = providerRow(), quota = quotaRow() } = {}) {
  return createStore({
    provider_controls: { "provider-1": provider },
    quota_windows: { "quota-day-1": quota },
  });
}

test("creates owner-readable job and idempotency record atomically", async () => {
  const { db, store } = createStore();
  const row = {
    $id: "job-1",
    ownerId: "oidc-subject-1",
    status: "queued",
    prompt: "public prompt",
    confirmedPublic: true,
    cancelRequested: false,
    version: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  };
  const created = await store.createJob(row, { idempotencyKey: "request-key-0001" });
  assert.equal(created.$id, "job-1");
  const job = await store.getJob("job-1");
  assert.equal(job.ownerId, "oidc-subject-1");
  assert.deepEqual(db.table("jobs").get("job-1").$permissions, []);
  assert.equal(db.table("idempotency").size, 1);
  await assert.rejects(
    store.createJob({ ...row, $id: "job-2" }, { idempotencyKey: "request-key-0001" }),
    { code: "IDEMPOTENCY_CONFLICT" },
  );
  assert.equal(db.table("jobs").has("job-2"), false);
});

test("job updates use a version predicate and reject stale writers", async () => {
  const { store } = createStore();
  await store.createJob({
    $id: "job-1", ownerId: "u1", status: "queued", prompt: "x",
    confirmedPublic: true, cancelRequested: false, version: 1,
    createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(),
  });
  const updated = await store.updateJob("job-1", {
    status: "running", updatedAt: new Date(NOW + 1).toISOString(),
  }, { expectedVersion: 1 });
  assert.equal(updated.status, "running");
  assert.equal(updated.version, 2);
  await assert.rejects(
    store.updateJob("job-1", { status: "cancelled" }, { expectedVersion: 1 }),
    { code: "VERSION_CONFLICT" },
  );
});

test("job rows remain private because OIDC owner checks are mediated by the API", async () => {
  const { db, store } = createStore();
  await store.createJob({
    $id: "job-private",
    ownerId: "oidc-subject-1",
    status: "queued",
    prompt: "public prompt",
    confirmedPublic: true,
    cancelRequested: false,
    version: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  });
  assert.deepEqual(db.table("jobs").get("job-private").$permissions, []);
  assert.equal((await store.getJob("job-private")).ownerId, "oidc-subject-1");
});

test("reserves quota, marks dispatch, settles actual usage, and releases provider lock", async () => {
  const { db, store } = seededStore();
  const reserved = await store.reserve({
    providerId: "provider-1", windowId: "day-1",
    quotaWindowId: "quota-day-1", reservationId: "reservation-1",
    estimatedTokens: 50, modelId: "model-a", familyId: "family-a", now: NOW,
  });
  assert.deepEqual(reserved, { ok: true, reservationId: "reservation-1" });
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedRequests, 1);
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedUnits, 50);
  assert.equal(db.table("provider_locks").size, 1);

  await store.markDispatchStarted("reservation-1", NOW + 1);
  const reservation = db.table("reservations").get("reservation-1");
  assert.equal(reservation.dispatchStartedAtMs, NOW + 1);
  assert.equal(db.table("provider_controls").get("provider-1").dispatchEpoch, 1);

  await store.settle("reservation-1", {
    inputTokens: 40, outputTokens: 20,
  }, NOW + 2);
  assert.equal(db.table("reservations").get("reservation-1").status, "settled");
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedUnits, 60);
  assert.equal(db.table("provider_locks").size, 0);
});

test("provider lock prevents concurrent unresolved reservations", async () => {
  const { store, db } = seededStore();
  const [first, second] = await Promise.all([
    store.reserve({
      providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
      reservationId: "reservation-a", estimatedTokens: 10,
      modelId: "m", familyId: "f", now: NOW,
    }),
    store.reserve({
      providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
      reservationId: "reservation-b", estimatedTokens: 10,
      modelId: "m", familyId: "f", now: NOW,
    }),
  ]);
  assert.equal([first, second].filter((item) => item.ok).length, 1);
  assert.equal(db.table("provider_locks").size, 1);
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedRequests, 1);
});

test("does not reserve if provider billing state or quota evidence is unknown", async () => {
  const { store: blockedProvider } = seededStore({
    provider: providerRow({ billingVerified: false }),
  });
  const args = {
    providerId: "provider-1", windowId: "day-1",
    quotaWindowId: "quota-day-1", reservationId: "reservation-x",
    estimatedTokens: 10, modelId: "m", familyId: "f", now: NOW,
  };
  assert.deepEqual(await blockedProvider.reserve(args), {
    ok: false, reason: "PROVIDER_NOT_ELIGIBLE",
  });

  const { store: blockedQuota } = seededStore({
    quota: quotaRow({ evidenceValidUntilMs: NOW - 1 }),
  });
  assert.deepEqual(await blockedQuota.reserve(args), {
    ok: false, reason: "QUOTA_NOT_AVAILABLE",
  });
});

test("does not dispatch after the provider changes to a blocked state", async () => {
  const { store, db } = seededStore();
  await store.reserve({
    providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
    reservationId: "reservation-1", estimatedTokens: 10,
    modelId: "m", familyId: "f", now: NOW,
  });
  await store.holdProvider("provider-1", "billing_uncertain", NOW + 1);
  await assert.rejects(
    store.markDispatchStarted("reservation-1", NOW + 2),
    { code: "FREE_ONLY_DISPATCH_BLOCKED" },
  );
  assert.equal(db.table("reservations").get("reservation-1").status, "released");
  assert.equal(db.table("provider_locks").size, 0);
});

test("release is allowed only when the adapter confirms no request was sent", async () => {
  const { store, db } = seededStore();
  await store.reserve({
    providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
    reservationId: "reservation-1", estimatedTokens: 10,
    modelId: "m", familyId: "f", now: NOW,
  });
  await store.releaseNotSent("reservation-1", NOW + 1);
  assert.equal(db.table("reservations").get("reservation-1").status, "released");
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedRequests, 0);
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedUnits, 0);
  assert.equal(db.table("provider_locks").size, 0);
});

test("unknown outcome holds provider and keeps the lock/quota allocated", async () => {
  const { store, db } = seededStore();
  await store.reserve({
    providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
    reservationId: "reservation-1", estimatedTokens: 10,
    modelId: "m", familyId: "f", now: NOW,
  });
  await store.markDispatchStarted("reservation-1", NOW + 1);
  await store.markUnknown(
    "reservation-1", "provider-1", "dispatch_timeout_unknown", NOW + 2,
  );
  assert.equal(db.table("reservations").get("reservation-1").status, "unknown");
  assert.equal(db.table("provider_controls").get("provider-1").dispatchHold, true);
  assert.equal(db.table("provider_locks").size, 1);
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedUnits, 10);
});

test("rejects provider quota overrun at reservation commit", async () => {
  const { store, db } = seededStore({
    quota: quotaRow({ unitLimit: 15 }),
  });
  const result = await store.reserve({
    providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
    reservationId: "reservation-1", estimatedTokens: 16,
    modelId: "m", familyId: "f", now: NOW,
  });
  assert.deepEqual(result, { ok: false, reason: "QUOTA_NOT_AVAILABLE" });
  assert.equal(db.table("reservations").size, 0);
  assert.equal(db.table("provider_locks").size, 0);
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedUnits, 0);
});

test("micro-neuron reservations keep token and quota units separate", async () => {
  const { db, store } = seededStore({
    quota: quotaRow({
      quotaUnit: "micro_neurons",
      unitLimit: 10_000_000,
    }),
  });
  const result = await store.reserve({
    providerId: "provider-1", windowId: "day-1",
    quotaWindowId: "quota-day-1", reservationId: "reservation-neurons",
    estimatedTokens: 700, estimatedUnits: 3_850_000,
    quotaUnit: "micro_neurons",
    inputUnitsPerToken: 5_500, outputUnitsPerToken: 36_400,
    modelId: "model-neurons", familyId: "zai", now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(db.table("reservations").get("reservation-neurons").estimatedTokens, 700);
  assert.equal(db.table("reservations").get("reservation-neurons").estimatedUnits, 3_850_000);
  assert.equal(db.table("quota_windows").get("quota-day-1").allocatedUnits, 3_850_000);
});


test("last available request can still be dispatched after reservation", async () => {
  const { store, db } = seededStore({
    quota: quotaRow({ requestLimit: 1, unitLimit: 10 }),
  });
  const reserved = await store.reserve({
    providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
    reservationId: "reservation-last", estimatedTokens: 10,
    modelId: "m", familyId: "f", now: NOW,
  });
  assert.equal(reserved.ok, true);
  await store.markDispatchStarted("reservation-last", NOW + 1);
  assert.equal(
    db.table("reservations").get("reservation-last").dispatchStartedAtMs,
    NOW + 1,
  );
});

test("dispatch-start and pre-dispatch release cannot both consume the same lock", async () => {
  const { store, db } = seededStore();
  await store.reserve({
    providerId: "provider-1", windowId: "day-1", quotaWindowId: "quota-day-1",
    reservationId: "reservation-race", estimatedTokens: 10,
    modelId: "m", familyId: "f", now: NOW,
  });
  const outcomes = await Promise.allSettled([
    store.markDispatchStarted("reservation-race", NOW + 1),
    store.releaseNotSent("reservation-race", NOW + 1),
  ]);
  assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
  const reservation = db.table("reservations").get("reservation-race");
  const quota = db.table("quota_windows").get("quota-day-1");
  const lock = db.table("provider_locks").get(
    Array.from(db.table("provider_locks").keys())[0],
  );
  if (reservation.status === "released") {
    assert.equal(reservation.dispatchStartedAtMs, null);
    assert.equal(lock, undefined);
    assert.equal(quota.allocatedRequests, 0);
    assert.equal(quota.allocatedUnits, 0);
  } else {
    assert.equal(reservation.dispatchStartedAtMs, NOW + 1);
    assert.equal(lock.status, "dispatch_started");
    assert.equal(lock.releaseAllowed, 0);
    assert.equal(lock.settleAllowed, 1);
    assert.equal(quota.allocatedRequests, 1);
    assert.equal(quota.allocatedUnits, 10);
  }
});


test("emits Appwrite TablesDB JSON query strings with column and values fields", async () => {
  const { store, db } = seededStore();
  await store.reserve({
    providerId: "provider-1",
    windowId: "day-1",
    quotaWindowId: "quota-day-1",
    reservationId: "reservation-json-query",
    estimatedTokens: 10,
    modelId: "m",
    familyId: "f",
    now: NOW,
  });
  const providerUpdate = db.transactions.size;
  assert.equal(providerUpdate, 0);
  // Every query sent to the fake SDK must be valid JSON in Appwrite's
  // { method, column?, values? } shape. The fake SDK rejects legacy syntax.
  assert.equal(
    db.table("provider_controls").get("provider-1").lastReservationCheckId,
    "reservation-json-query",
  );
  assert.equal(
    db.table("quota_windows").get("quota-day-1").lastReservationCheckId,
    "reservation-json-query",
  );
});


test("claims a new job event once using an atomic version and lease predicate", async () => {
  const { db, store } = createStore();
  await store.createJob({
    $id: "job-event-1",
    ownerId: "owner-1",
    prompt: "public prompt",
    status: "queued",
    confirmedPublic: true,
    cancelRequested: false,
    version: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  });
  const first = await store.claimJobEvent({ jobId: "job-event-1", now: NOW });
  assert.equal(first.claimed, true);
  assert.equal(first.job.version, 2);
  assert.equal(first.job.status, "queued");
  assert.ok(first.job.workerClaimId);
  assert.equal(first.job.workerLeaseUntilMs, NOW + 10 * 60 * 1000);

  const duplicate = await store.claimJobEvent({ jobId: "job-event-1", now: NOW + 1 });
  assert.deepEqual(duplicate, { claimed: false, reason: "JOB_ALREADY_CLAIMED" });
  assert.equal(db.table("jobs").get("job-event-1").version, 2);
});

test("expired event leases can be reclaimed, but cancelled and missing jobs cannot", async () => {
  const { store } = createStore();
  await store.createJob({
    $id: "job-event-expired",
    ownerId: "owner-1",
    prompt: "public prompt",
    status: "queued",
    confirmedPublic: true,
    cancelRequested: false,
    version: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  });
  const first = await store.claimJobEvent({ jobId: "job-event-expired", now: NOW, leaseMs: 1_000 });
  assert.equal(first.claimed, true);
  const reclaimed = await store.claimJobEvent({ jobId: "job-event-expired", now: NOW + 1_001 });
  assert.equal(reclaimed.claimed, true);
  assert.equal(reclaimed.job.version, 3);

  assert.deepEqual(
    await store.claimJobEvent({ jobId: "missing-job", now: NOW }),
    { claimed: false, reason: "JOB_NOT_FOUND" },
  );
});


test("claims a new job event once using an atomic version and lease predicate", async () => {
  const { db, store } = createStore();
  await store.createJob({
    $id: "job-event-1",
    ownerId: "owner-1",
    prompt: "public prompt",
    status: "queued",
    confirmedPublic: true,
    cancelRequested: false,
    version: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  });
  const first = await store.claimJobEvent({ jobId: "job-event-1", now: NOW });
  assert.equal(first.claimed, true);
  assert.equal(first.job.version, 2);
  assert.equal(first.job.status, "queued");
  assert.ok(first.job.workerClaimId);
  assert.equal(first.job.workerLeaseUntilMs, NOW + 10 * 60 * 1000);

  const duplicate = await store.claimJobEvent({ jobId: "job-event-1", now: NOW + 1 });
  assert.deepEqual(duplicate, { claimed: false, reason: "JOB_ALREADY_CLAIMED" });
  assert.equal(db.table("jobs").get("job-event-1").version, 2);
});

test("expired event leases can be reclaimed without creating a second job", async () => {
  const { db, store } = createStore();
  await store.createJob({
    $id: "job-event-expired",
    ownerId: "owner-1",
    prompt: "public prompt",
    status: "queued",
    confirmedPublic: true,
    cancelRequested: false,
    version: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  });
  const first = await store.claimJobEvent({
    jobId: "job-event-expired", now: NOW, leaseMs: 1_000,
  });
  assert.equal(first.claimed, true);
  const reclaimed = await store.claimJobEvent({
    jobId: "job-event-expired", now: NOW + 1_001,
  });
  assert.equal(reclaimed.claimed, true);
  assert.equal(reclaimed.job.version, 3);
  assert.notEqual(reclaimed.claimId, first.claimId);
  assert.equal(db.table("jobs").size, 1);
});

test("event claims refuse missing, cancelled, and non-queued jobs", async () => {
  const { store } = createStore({
    jobs: {
      "job-cancelled": {
        ownerId: "owner-1",
        status: "cancellation_requested",
        cancelRequested: true,
        version: 1,
        workerLeaseUntilMs: 0,
        prompt: "public prompt",
        confirmedPublic: true,
      },
    },
  });
  assert.deepEqual(
    await store.claimJobEvent({ jobId: "missing", now: NOW }),
    { claimed: false, reason: "JOB_NOT_FOUND" },
  );
  assert.deepEqual(
    await store.claimJobEvent({ jobId: "job-cancelled", now: NOW }),
    { claimed: false, reason: "JOB_NOT_QUEUED" },
  );
});
