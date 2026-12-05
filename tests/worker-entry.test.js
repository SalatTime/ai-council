import test from "node:test";
import assert from "node:assert/strict";
import worker, { handleScheduledReconciliation, handleWorkerRequest } from "../worker/index.js";

test("health route is read-only and reports live connectors disabled", async () => {
  const response = await worker.fetch(new Request("https://council.example/health"), {});
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.mode, "scaffold-only");
  assert.equal(body.liveProviderCalls, "disabled");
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


test("scheduled event runs both bounded reconciliation phases against D1", async () => {
  const statements = [];
  const DB = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async run() {
          statements.push({ sql: this.sql, values: this.values });
          return { success: true, meta: { changes: 0 } };
        },
      };
      return statement;
    },
  };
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
    releasedBeforeDispatch: 0,
    markedUnknownAfterDispatch: 0,
  });
  assert.equal(statements.length, 2);
  assert.match(statements[0].sql, /dispatch_started_at_ms IS NULL/);
  assert.deepEqual(statements[0].values, [
    scheduledTime, scheduledTime - 120_000, 5,
  ]);
  assert.match(statements[1].sql, /dispatch_started_at_ms IS NOT NULL/);
  assert.deepEqual(statements[1].values, [
    scheduledTime, scheduledTime - 1_800_000, 5,
  ]);
});
