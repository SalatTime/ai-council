import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  createDisabledAdapters,
  handleScheduledReconciliation,
  handleWorkerRequest,
} from "../worker/index.js";

function makeD1({
  schemaError = null,
  runErrors = [],
  changes = [],
  candidateResults = [],
  eligibilityError = null,
} = {}) {
  const runs = [];
  const allCalls = [];
  let runIndex = 0;

  return {
    runs,
    allCalls,
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async all() {
          allCalls.push({ sql, values: this.values });
          if (schemaError) throw schemaError;
          if (sql.includes("JOIN provider_controls p") && sql.includes("FROM provider_models m")) {
            if (eligibilityError) throw eligibilityError;
            return { success: true, results: candidateResults };
          }
          return { success: true, results: [] };
        },
        async run() {
          runs.push({ sql, values: this.values });
          const error = runErrors[runIndex];
          runIndex += 1;
          if (error) throw error;
          return { success: true, meta: { changes: changes.shift() ?? 0 } };
        },
      };
    },
  };
}

test("Android WebView CORS preflight is limited to the exact Capacitor HTTPS origin", async () => {
  const allowed = await worker.fetch(new Request("https://council.example/v1/council/stream", {
    method: "OPTIONS",
    headers: {
      origin: "https://localhost",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type,accept",
    },
  }), {});

  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://localhost");
  assert.equal(allowed.headers.get("access-control-allow-methods"), "POST, OPTIONS");
  assert.equal(
    allowed.headers.get("access-control-allow-headers"),
    "Authorization, Content-Type, Accept",
  );
  assert.equal(allowed.headers.get("access-control-max-age"), "600");
  assert.equal(allowed.headers.get("vary"), "Origin");
  assert.equal(allowed.headers.get("access-control-allow-credentials"), null);

  const denied = await worker.fetch(new Request("https://council.example/v1/council/stream", {
    method: "OPTIONS",
    headers: {
      origin: "https://attacker.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type",
    },
  }), {});
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);

  const deniedHeader = await worker.fetch(new Request("https://council.example/v1/council/stream", {
    method: "OPTIONS",
    headers: {
      origin: "https://localhost",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,x-api-key",
    },
  }), {});
  assert.equal(deniedHeader.status, 403);
});

test("API error responses expose CORS only to the approved Android WebView origin", async () => {
  const allowed = await handleWorkerRequest(
    new Request("https://council.example/v1/council/stream", {
      method: "POST",
      headers: {
        origin: "https://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({ prompt: "Public question", dataClassification: "PUBLIC" }),
    }),
    {},
  );
  assert.equal(allowed.status, 503);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://localhost");
  assert.equal((await allowed.json()).error, "SERVER_NOT_CONFIGURED_FAIL_CLOSED");

  const denied = await handleWorkerRequest(
    new Request("https://council.example/v1/council/stream", {
      method: "POST",
      headers: {
        origin: "https://attacker.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ prompt: "Public question", dataClassification: "PUBLIC" }),
    }),
    {},
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  assert.equal((await denied.json()).error, "ORIGIN_NOT_ALLOWED");
});

test("health route reports missing staging bindings honestly without provider calls", async () => {
  let providerCalls = 0;
  const response = await worker.fetch(new Request("https://council.example/health"), {
    AI: { async run() { providerCalls += 1; return {}; } },
  });
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.mode, "staging-runtime");
  assert.equal(body.status, "ok");
  assert.equal(body.runtimeReady, false);
  assert.equal(body.inferenceReady, false);
  assert.equal(body.providerEligible, null);
  assert.equal(body.apiReady, false);
  assert.equal(body.bindings.database, false);
  assert.equal(body.liveProviderCalls, "disabled-until-configured");
  assert.equal(providerCalls, 0);
});

test("health route confirms complete staging runtime bindings and auth-mode schema", async () => {
  let providerCalls = 0;
  const DB = makeD1();
  const response = await worker.fetch(new Request("https://council.example/health"), {
    DB,
    AI: { async run() { providerCalls += 1; return {}; } },
    OIDC_ISSUER: "https://identity.example.test/",
    OIDC_AUDIENCE: "ai-council-api",
    OIDC_JWKS_URL: "https://identity.example.test/.well-known/jwks.json",
    OIDC_ALLOWED_SUBJECTS: "user-123",
    OIDC_ALLOWED_CLIENT_IDS: "native-mobile-client-id",
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, "ok");
  assert.equal(body.runtimeReady, true);
  assert.equal(body.inferenceReady, false);
  assert.equal(body.providerEligible, false);
  assert.equal(body.apiReady, true);
  assert.deepEqual(body.bindings, {
    database: true, workersAi: true, oidc: true, schema: true,
  });
  assert.equal(body.liveProviderCalls, "disabled-until-configured");
  assert.equal(DB.allCalls.length, 5);
  assert.equal(providerCalls, 0);
});

test("health reports inference readiness only when an eligible provider exists, without provider calls", async () => {
  let providerCalls = 0;
  const DB = makeD1({
    candidateResults: [{
      providerId: "staging-candidate-provider",
      adapterId: "staging-candidate-adapter",
      authMode: "api_key",
      privacyMode: "standard",
      modelId: "staging-candidate-model",
      familyId: "staging-candidate-family",
      windowId: "staging-candidate-window",
      quotaUnit: "tokens",
      inputUnitsPerToken: 1,
      outputUnitsPerToken: 1,
    }],
  });
  const response = await worker.fetch(new Request("https://council.example/health"), {
    DB,
    AI: { async run() { providerCalls += 1; return {}; } },
    OIDC_ISSUER: "https://identity.example.test/",
    OIDC_AUDIENCE: "ai-council-api",
    OIDC_JWKS_URL: "https://identity.example.test/.well-known/jwks.json",
    OIDC_ALLOWED_SUBJECTS: "user-123",
    OIDC_ALLOWED_CLIENT_IDS: "native-mobile-client-id",
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.runtimeReady, true);
  assert.equal(body.inferenceReady, true);
  assert.equal(body.providerEligible, true);
  assert.equal(body.liveProviderCalls, "quota-and-approval-gated");
  assert.equal(providerCalls, 0);
  assert.doesNotMatch(JSON.stringify(body), /staging-candidate/);
});

test("health keeps runtime readiness but never claims inference when eligibility cannot be proven", async () => {
  const DB = makeD1({ eligibilityError: new Error("no such column: unit_limit") });
  const response = await worker.fetch(new Request("https://council.example/health"), {
    DB,
    AI: { async run() { return {}; } },
    OIDC_ISSUER: "https://identity.example.test/",
    OIDC_AUDIENCE: "ai-council-api",
    OIDC_JWKS_URL: "https://identity.example.test/.well-known/jwks.json",
    OIDC_ALLOWED_SUBJECTS: "user-123",
    OIDC_ALLOWED_CLIENT_IDS: "native-mobile-client-id",
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.runtimeReady, true);
  assert.equal(body.inferenceReady, false);
  assert.equal(body.providerEligible, null);
  assert.equal(body.liveProviderCalls, "disabled-until-configured");
});

test("health route validates OIDC URL configuration without fetching JWKS", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("health must not fetch JWKS");
  };
  try {
    const response = await worker.fetch(new Request("https://council.example/health"), {
      DB: makeD1(),
      AI: { async run() { return {}; } },
      OIDC_ISSUER: "http://insecure.example.test/",
      OIDC_AUDIENCE: "ai-council-api",
      OIDC_JWKS_URL: "http://insecure.example.test/.well-known/jwks.json",
      OIDC_ALLOWED_SUBJECTS: "user-123",
      OIDC_ALLOWED_CLIENT_IDS: "native-mobile-client-id",
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.runtimeReady, false);
    assert.equal(body.inferenceReady, false);
    assert.equal(body.apiReady, false);
    assert.equal(body.bindings.oidc, false);
    assert.equal(body.bindings.schema, true);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("respond route fails closed on invalid OIDC configuration before touching D1", async () => {
  let databaseTouched = false;
  const response = await handleWorkerRequest(
    new Request("https://council.example/v1/respond", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer not-a-jwt",
      },
      body: JSON.stringify({
        prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
      }),
    }),
    {
      DB: { prepare() { databaseTouched = true; throw new Error("must not query"); } },
      OIDC_ISSUER: "http://insecure.example.test/",
      OIDC_AUDIENCE: "ai-council-api",
      OIDC_JWKS_URL: "http://insecure.example.test/.well-known/jwks.json",
      OIDC_ALLOWED_SUBJECTS: "user-123",
      OIDC_ALLOWED_CLIENT_IDS: "native-mobile-client-id",
    },
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "SERVER_NOT_CONFIGURED_FAIL_CLOSED");
  assert.equal(databaseTouched, false);
});

test("respond route fails closed without D1 and trusted OIDC configuration", async () => {
  const response = await handleWorkerRequest(
    new Request("https://council.example/v1/respond", { method: "POST" }),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "SERVER_NOT_CONFIGURED_FAIL_CLOSED");
});

test("unknown route returns 404 without touching any provider", async () => {
  const response = await worker.fetch(new Request("https://council.example/anything"), {});
  assert.equal(response.status, 404);
});

test("disabled provider adapters remain inaccessible without trusted OIDC configuration", async () => {
  const response = await handleWorkerRequest(
    new Request("https://council.example/v1/respond", { method: "POST" }),
    { DB: { prepare() { throw new Error("Must not be reached without auth"); } } },
  );
  assert.equal(response.status, 503);
});

test("worker disabled adapter factory never dispatches", async () => {
  const adapters = createDisabledAdapters();
  assert.equal(adapters.get(""), null);
  assert.equal(adapters.get(null), null);
  const adapter = adapters.get("openai-compatible");
  await assert.rejects(adapter.complete({ prompt: "Hello" }), (error) => {
    assert.equal(error.message, "LIVE_CONNECTORS_DISABLED");
    assert.equal(error.dispatchState, "not_sent");
    return true;
  });
});

test("rejects malformed OIDC bearer tokens before querying D1", async () => {
  let databaseTouched = false;
  const response = await handleWorkerRequest(
    new Request("https://council.example/v1/respond", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer not-a-jwt",
      },
      body: JSON.stringify({
        prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
      }),
    }),
    {
      DB: { prepare() { databaseTouched = true; throw new Error("must not query"); } },
      OIDC_ISSUER: "https://identity.example.test/",
      OIDC_AUDIENCE: "ai-council-api",
      OIDC_JWKS_URL: "https://identity.example.test/.well-known/jwks.json",
      OIDC_ALLOWED_SUBJECTS: "user-123",
      OIDC_ALLOWED_CLIENT_IDS: "native-mobile-client-id",
    },
  );
  assert.equal(response.status, 401);
  assert.equal(databaseTouched, false);
});

test("scheduled reconciliation requires a configured D1 binding", async () => {
  await assert.rejects(
    handleScheduledReconciliation({ scheduledTime: Date.now() }, {}),
    /D1 binding is required/,
  );
});

test("scheduled reconciliation skips safely when the D1 schema is absent", async () => {
  const DB = makeD1({
    schemaError: new Error("D1_ERROR: no such table: quota_reservations"),
  });
  const result = await handleScheduledReconciliation(
    { scheduledTime: 1_800_000_000_000 },
    { DB },
  );
  assert.deepEqual(result, {
    releasedBeforeDispatch: 0,
    markedUnknownAfterDispatch: 0,
    reconciliationStatus: "schema_not_ready",
  });
  assert.equal(DB.allCalls.length, 1);
  assert.match(DB.allCalls[0].sql, /FROM quota_reservations/);
  assert.match(DB.allCalls[0].sql, /dispatch_started_at_ms/);
  assert.equal(DB.runs.length, 0);
});

test("scheduled event runs both bounded reconciliation phases against D1", async () => {
  const DB = makeD1({ changes: [1, 1] });
  const scheduledTime = 1_800_000_000_000;
  let scheduledPromise;
  worker.scheduled(
    { scheduledTime },
    { DB },
    { waitUntil(promise) { scheduledPromise = promise; } },
  );
  assert.ok(scheduledPromise instanceof Promise);
  const result = await scheduledPromise;
  assert.deepEqual(result, {
    releasedBeforeDispatch: 1,
    markedUnknownAfterDispatch: 1,
    reconciliationStatus: "completed",
  });
  assert.equal(DB.runs.length, 2);
  assert.match(DB.runs[0].sql, /dispatch_started_at_ms IS NULL/);
  assert.deepEqual(DB.runs[0].values, [
    scheduledTime, scheduledTime - 120_000, 5,
  ]);
  assert.match(DB.runs[1].sql, /dispatch_started_at_ms IS NOT NULL/);
  assert.deepEqual(DB.runs[1].values, [
    scheduledTime, scheduledTime - 1_800_000, 5,
  ]);
});

test("repeated scheduled reconciliation runs are idempotent", async () => {
  const DB = makeD1({ changes: [1, 1, 0, 0] });
  const scheduledTime = 1_800_000_000_000;

  const first = await handleScheduledReconciliation({ scheduledTime }, { DB });
  const second = await handleScheduledReconciliation({ scheduledTime }, { DB });

  assert.deepEqual(first, {
    releasedBeforeDispatch: 1,
    markedUnknownAfterDispatch: 1,
    reconciliationStatus: "completed",
  });
  assert.deepEqual(second, {
    releasedBeforeDispatch: 0,
    markedUnknownAfterDispatch: 0,
    reconciliationStatus: "completed",
  });
  assert.equal(DB.runs.length, 4);
  for (let index = 0; index < DB.runs.length; index += 2) {
    assert.match(DB.runs[index].sql, /status='reserved'/);
    assert.match(DB.runs[index].sql, /dispatch_started_at_ms IS NULL/);
    assert.deepEqual(DB.runs[index].values, [
      scheduledTime, scheduledTime - 120_000, 5,
    ]);
    assert.match(DB.runs[index + 1].sql, /status='reserved'/);
    assert.match(DB.runs[index + 1].sql, /dispatch_started_at_ms IS NOT NULL/);
    assert.deepEqual(DB.runs[index + 1].values, [
      scheduledTime, scheduledTime - 1_800_000, 5,
    ]);
  }
});

test("partially applied migrations are reported as schema_not_ready without throwing", async () => {
  const DB = makeD1({
    runErrors: [new Error("D1_ERROR: no such column: dispatch_started_at_ms")],
  });
  const result = await handleScheduledReconciliation(
    { scheduledTime: 1_800_000_000_000 },
    { DB },
  );
  assert.deepEqual(result, {
    releasedBeforeDispatch: 0,
    markedUnknownAfterDispatch: 0,
    reconciliationStatus: "schema_not_ready",
  });
});

test("unexpected reconciliation errors fail closed without exposing database details", async () => {
  const DB = makeD1({
    runErrors: [new Error("D1_ERROR: internal detail that must not be returned")],
  });
  const result = await handleScheduledReconciliation(
    { scheduledTime: 1_800_000_000_000 },
    { DB },
  );
  assert.deepEqual(result, {
    releasedBeforeDispatch: 0,
    markedUnknownAfterDispatch: 0,
    reconciliationStatus: "reconciliation_failed",
  });
  assert.ok(!JSON.stringify(result).includes("internal detail"));
});

test("schema preflight failures do not run update phases", async () => {
  const DB = makeD1({ schemaError: new Error("D1_ERROR: unavailable") });
  const result = await handleScheduledReconciliation(
    { scheduledTime: 1_800_000_000_000 },
    { DB },
  );
  assert.equal(result.reconciliationStatus, "reconciliation_failed");
  assert.equal(DB.runs.length, 0);
});

test("scheduled reconciliation falls back to the wall clock when scheduledTime is invalid", async () => {
  const DB = makeD1({ changes: [0, 0] });
  const before = Date.now();
  const result = await handleScheduledReconciliation(
    { scheduledTime: "not-a-number" },
    { DB },
  );
  const after = Date.now();

  assert.equal(result.reconciliationStatus, "completed");
  assert.equal(DB.runs.length, 2);
  const now = DB.runs[0].values[0];
  assert.ok(Number.isSafeInteger(now));
  assert.ok(now >= before && now <= after);
  assert.deepEqual(DB.runs[0].values.slice(1), [now - 120_000, 5]);
});
