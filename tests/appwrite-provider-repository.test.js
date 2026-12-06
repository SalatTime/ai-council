import test from "node:test";
import assert from "node:assert/strict";
import {
  AppwriteProviderRepository,
  createAppwriteCouncilEngine,
  createAppwriteQuotaLedger,
  createAppwriteSecretStore,
} from "../platform/appwrite-free-pilot/provider-repository.js";

const NOW = Date.parse("2026-12-07T00:00:00.000Z");
const TABLES = {
  jobs: "jobs",
  idempotency: "idempotency",
  quotaWindows: "quota_windows",
  reservations: "reservations",
  providerControls: "provider_controls",
  providerLocks: "provider_locks",
  providerModels: "provider_models",
};

function parseQuery(value) {
  const parsed = JSON.parse(value);
  if (!parsed || typeof parsed.method !== "string") throw new Error("APPWRITE_QUERY_INVALID");
  return parsed;
}

function match(row, queryText) {
  const query = parseQuery(queryText);
  if (query.method === "limit" || query.method === "orderAsc") return true;
  const value = row[query.column];
  if (query.method === "equal") return query.values.includes(value);
  if (query.method === "lessThanEqual") return value <= query.values[0];
  if (query.method === "greaterThan") return value > query.values[0];
  throw new Error("APPWRITE_QUERY_UNSUPPORTED");
}

function fakeTables(seed) {
  return {
    async getRow({ tableId, rowId }) {
      const row = seed[tableId]?.find((entry) => entry.$id === rowId);
      if (!row) {
        const error = new Error("not found");
        error.code = 404;
        throw error;
      }
      return structuredClone(row);
    },
    async listRows({ tableId, queries = [] }) {
      let rows = (seed[tableId] || []).filter((row) =>
        queries.every((query) => match(row, query)));
      const order = queries.map(parseQuery).find((query) => query.method === "orderAsc");
      if (order) rows.sort((a, b) => a[order.column] - b[order.column]);
      const limit = queries.map(parseQuery).find((query) => query.method === "limit");
      const total = rows.length;
      if (limit) rows = rows.slice(0, limit.values[0]);
      return { rows: structuredClone(rows), total };
    },
  };
}

function validProvider(overrides = {}) {
  return {
    $id: "provider-1",
    enabled: true,
    freeStatus: "VERIFIED_FREE",
    billingVerified: true,
    officialEvidenceVerified: true,
    registryEvidenceValidUntilMs: NOW + 60_000,
    humanApproved: true,
    trialApproved: false,
    trialEndsAtMs: null,
    restrictionsAcknowledged: true,
    privacyExceptionAcknowledged: false,
    paidPathEnabled: false,
    autoRechargeEnabled: false,
    cardRequired: false,
    cardPresent: false,
    dispatchHold: false,
    secretBindingName: "GROQ_API_KEY",
    ...overrides,
  };
}

function validQuota(overrides = {}) {
  return {
    $id: "quota-day-1",
    providerId: "provider-1",
    windowId: "day-1",
    quotaState: "available",
    quotaUnit: "tokens",
    evidenceSource: "documented_limit_with_local_counter",
    evidenceCheckedAtMs: NOW - 1,
    evidenceValidUntilMs: NOW + 60_000,
    windowStartsAtMs: NOW - 1,
    windowEndsAtMs: NOW + 60_000,
    requestLimit: 10,
    unitLimit: 1000,
    allocatedRequests: 0,
    allocatedUnits: 0,
    ...overrides,
  };
}

function validModel(overrides = {}) {
  return {
    $id: "model-1",
    providerId: "provider-1",
    adapterId: "groq-chat-completions",
    authMode: "api_key",
    privacyMode: "standard",
    modelId: "model/1",
    familyId: "model-family",
    quotaUnit: "tokens",
    inputUnitsPerToken: 1,
    outputUnitsPerToken: 1,
    priority: 1,
    enabled: true,
    supportsPublic: true,
    rolesCsv: "analysis,critique,alternative,answer",
    ...overrides,
  };
}

function repository(seed = {}) {
  return new AppwriteProviderRepository({
    tablesDB: fakeTables(seed),
    databaseId: "db",
    tables: TABLES,
    clock: () => NOW,
  });
}

test("selects only a verified free public model and returns server-selected window metadata", async () => {
  const repo = repository({
    provider_models: [validModel()],
    provider_controls: [validProvider()],
    quota_windows: [validQuota()],
    provider_locks: [],
  });
  const candidates = await repo.selectCandidates({
    role: "analysis", dataClassification: "PUBLIC", now: NOW,
  });
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0], {
    providerId: "provider-1",
    adapterId: "groq-chat-completions",
    authMode: "api_key",
    privacyMode: "standard",
    modelId: "model/1",
    familyId: "model-family",
    windowId: "day-1",
    quotaWindowId: "quota-day-1",
    quotaUnit: "tokens",
    inputUnitsPerToken: 1,
    outputUnitsPerToken: 1,
    priority: 1,
  });
});

test("blocks billing uncertainty, paid paths, cards, stale evidence, exhausted quota, and active locks", async () => {
  const model = validModel();
  const base = {
    provider_models: [model],
    quota_windows: [validQuota()],
    provider_locks: [],
  };
  for (const provider of [
    validProvider({ billingVerified: false }),
    validProvider({ paidPathEnabled: true }),
    validProvider({ autoRechargeEnabled: true }),
    validProvider({ cardRequired: true }),
    validProvider({ cardPresent: true }),
    validProvider({ officialEvidenceVerified: false }),
    validProvider({ registryEvidenceValidUntilMs: NOW - 1 }),
    validProvider({ humanApproved: false }),
    validProvider({ dispatchHold: true }),
  ]) {
    const repo = repository({ ...base, provider_controls: [provider] });
    assert.equal((await repo.selectCandidates({
      role: "analysis", dataClassification: "PUBLIC", now: NOW,
    })).length, 0);
  }
  const exhausted = repository({
    ...base,
    provider_controls: [validProvider()],
    quota_windows: [validQuota({ allocatedUnits: 1000 })],
  });
  assert.equal((await exhausted.selectCandidates({
    role: "analysis", dataClassification: "PUBLIC", now: NOW,
  })).length, 0);
  const locked = repository({
    ...base,
    provider_controls: [validProvider()],
    provider_locks: [{ $id: "lock-1", providerId: "provider-1", reservationId: "r1" }],
  });
  assert.equal((await locked.selectCandidates({
    role: "analysis", dataClassification: "PUBLIC", now: NOW,
  })).length, 0);
});

test("applies role and public-search privacy restrictions", async () => {
  const repo = repository({
    provider_models: [validModel()],
    provider_controls: [validProvider()],
    quota_windows: [validQuota()],
    provider_locks: [],
  });
  assert.equal((await repo.selectCandidates({
    role: "search", dataClassification: "PUBLIC_SEARCH_QUERY", now: NOW,
  })).length, 0);
  await assert.rejects(
    repo.selectCandidates({
      role: "analysis", dataClassification: "PRIVATE", now: NOW,
    }),
    /APPWRITE_CANDIDATE_SELECTION_INPUT_INVALID/,
  );
  const emergency = repository({
    provider_models: [validModel({
      privacyMode: "emergency_public_query_only",
      rolesCsv: "search",
      supportsPublic: false,
    })],
    provider_controls: [validProvider({ privacyExceptionAcknowledged: true })],
    quota_windows: [validQuota()],
    provider_locks: [],
  });
  assert.equal((await emergency.selectCandidates({
    role: "search", dataClassification: "PUBLIC_SEARCH_QUERY", now: NOW,
  })).length, 1);
});

test("maps quota-window logical ID to the exact Appwrite row ID without client input", async () => {
  const repo = repository({
    quota_windows: [validQuota()],
  });
  assert.equal(await repo.resolveQuotaWindowId("provider-1", "day-1"), "quota-day-1");
  assert.equal(await repo.resolveQuotaWindowId("provider-2", "day-1"), null);
  assert.equal(await repo.resolveQuotaWindowId("provider-1", "other"), null);
});

test("converts Appwrite rows into the same strict eligibility snapshot as the D1 repository", async () => {
  const repo = repository({
    provider_controls: [validProvider()],
    quota_windows: [validQuota()],
  });
  const snapshot = await repo.getSnapshot("provider-1", "day-1", NOW);
  assert.equal(snapshot.providerId, "provider-1");
  assert.equal(snapshot.billing.verification, "no_paid_path_confirmed");
  assert.equal(snapshot.billing.cardPresent, false);
  assert.equal(snapshot.quota.remainingRequests, 10);
  assert.equal(snapshot.quota.remainingTokens, 1000);
  assert.equal(snapshot.quota.evidenceSource, "documented_limit_with_local_counter");
});

test("secret store reads only a validated server environment binding name", async () => {
  const repo = repository({
    provider_controls: [validProvider()],
  });
  const secrets = createAppwriteSecretStore({
    repository: repo,
    environment: { GROQ_API_KEY: "server-side-secret" },
  });
  assert.equal(await secrets.getApiKey("provider-1"), "server-side-secret");
  assert.equal(await secrets.getApiKey("missing"), null);
  const unsafe = repository({
    provider_controls: [validProvider({ secretBindingName: "process.env" })],
  });
  assert.equal(await createAppwriteSecretStore({
    repository: unsafe,
    environment: { "process.env": "must-not-read" },
  }).getApiKey("provider-1"), null);
});

test("quota ledger resolves quota row IDs server-side and delegates the atomic reservation", async () => {
  const calls = [];
  const ledger = createAppwriteQuotaLedger({
    repository: {
      async resolveQuotaWindowId(providerId, windowId) {
        calls.push({ providerId, windowId });
        return "quota-day-1";
      },
    },
    store: {
      async reserve(input) {
        calls.push(input);
        return { ok: true, reservationId: input.reservationId };
      },
      markDispatchStarted() {},
      settle() {},
      releaseNotSent() {},
      markUnknown() {},
      holdProvider() {},
    },
  });
  const result = await ledger.reserve({
    providerId: "provider-1",
    windowId: "day-1",
    reservationId: "reservation-1",
    estimatedTokens: 5,
    modelId: "m",
    familyId: "f",
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0], { providerId: "provider-1", windowId: "day-1" });
  assert.equal(calls[1].quotaWindowId, "quota-day-1");
});


test("existing Council orchestrator is wired but the Appwrite pilot gate prevents every adapter lookup", async () => {
  const db = fakeTables({
    provider_models: [validModel()],
    provider_controls: [validProvider()],
    quota_windows: [validQuota()],
    provider_locks: [],
  });
  for (const method of [
    "createTransaction", "updateTransaction", "createRow", "updateRows",
    "updateRow", "incrementRowColumn", "decrementRowColumn", "deleteRow",
  ]) {
    db[method] = async () => {
      throw new Error("STORAGE_WRITE_MUST_NOT_RUN_IN_THIS_ORCHESTRATOR_GATE_TEST");
    };
  }

  const internalToken = "per-invocation-internal-token";
  let beforeGateway = 0;
  let adapterLookups = 0;
  let adapterCalls = 0;
  const engine = createAppwriteCouncilEngine({
    tablesDB: db,
    databaseId: "db",
    tables: TABLES,
    authenticate: async (request) =>
      request.headers.get("authorization") === "Bearer " + internalToken
        ? { subjectId: "owner-from-durable-job" }
        : null,
    adapters: {
      get() {
        adapterLookups += 1;
        return {
          async validatePreDispatch() { adapterCalls += 1; },
          async complete() { adapterCalls += 1; return { answer: "must never execute" }; },
        };
      },
    },
    beforeGatewayRequest: async () => { beforeGateway += 1; },
    clock: () => NOW,
  });

  assert.equal(engine.liveDispatchEnabled, false);
  assert.equal(engine.freePlanVerified, false);
  const response = await engine.orchestrator(new Request(
    "https://internal.council/v1/council/stream",
    {
      method: "POST",
      headers: {
        "authorization": "Bearer " + internalToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        prompt: "public orchestration test",
        dataClassification: "PUBLIC",
      }),
    },
  ));
  const stream = await response.text();
  assert.equal(response.status, 200);
  assert.match(stream, /event: error/);
  assert.match(stream, /NO_ELIGIBLE_FREE_PROVIDER/);
  assert.equal(beforeGateway, 1);
  assert.equal(adapterLookups, 0);
  assert.equal(adapterCalls, 0);
});
