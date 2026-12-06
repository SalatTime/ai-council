import test from "node:test";
import assert from "node:assert/strict";
import { readAppwritePilotConfig } from "../platform/appwrite-free-pilot/config.js";
import { createAppwriteJobsApi, runAppwriteCouncilJob } from "../platform/appwrite-free-pilot/jobs.js";

const env = {
  APPWRITE_ENDPOINT: "https://fra.cloud.appwrite.io/v1",
  APPWRITE_PROJECT_ID: "project-test",
  APPWRITE_API_KEY: "server-only-test-secret",
};

test("accepts only HTTPS Appwrite Cloud endpoint and keeps live dispatch disabled", () => {
  const config = readAppwritePilotConfig(env);
  assert.equal(config.endpoint, "https://fra.cloud.appwrite.io/v1");
  assert.equal(config.liveDispatchEnabled, false);
  assert.equal(config.freePlanVerified, false);
  assert.equal(config.apiKey, env.APPWRITE_API_KEY);
});

test("fails closed for missing secrets, HTTP cloud endpoints, and foreign hosts", () => {
  assert.throws(() => readAppwritePilotConfig({ ...env, APPWRITE_API_KEY: "" }), {
    code: "APPWRITE_SERVER_CONFIG_INCOMPLETE",
  });
  assert.throws(() => readAppwritePilotConfig({ ...env, APPWRITE_ENDPOINT: "http://fra.cloud.appwrite.io" }), {
    code: "APPWRITE_ENDPOINT_MUST_USE_HTTPS",
  });
  assert.throws(() => readAppwritePilotConfig({ ...env, APPWRITE_ENDPOINT: "https://example.com" }), {
    code: "APPWRITE_ENDPOINT_HOST_NOT_ALLOWED",
  });
});

function setupStore(initial = []) {
  const rows = new Map(initial.map((row) => [row.$id, structuredClone(row)]));
  return {
    rows,
    async createJob(row) {
      if (rows.has(row.$id)) throw new Error("DUPLICATE");
      rows.set(row.$id, structuredClone(row));
      return rows.get(row.$id);
    },
    async getJob(id) {
      return rows.has(id) ? structuredClone(rows.get(id)) : null;
    },
    async updateJob(id, patch, options = {}) {
      const current = rows.get(id);
      if (!current) throw new Error("NOT_FOUND");
      if (options.expectedVersion !== undefined && current.version !== options.expectedVersion) {
        const error = new Error("VERSION_CONFLICT");
        error.code = "VERSION_CONFLICT";
        throw error;
      }
      const next = { ...current, ...patch, version: (current.version ?? 0) + 1 };
      rows.set(id, next);
      return structuredClone(next);
    },
  };
}

function request(url, method = "GET", body = undefined, headers = {}) {
  return new Request(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("creates a confirmed public job and does not accept client-supplied owner/provider fields", async () => {
  const store = setupStore();
  const api = createAppwriteJobsApi({
    authenticate: async () => ({ subjectId: "user-1" }),
    store,
    newId: () => "job-1",
  });
  const response = await api(request("https://pilot.test/v1/jobs", "POST", {
    prompt: "Summarize public documentation",
    confirmedPublic: true,
    ownerId: "attacker",
    providerId: "paid-provider",
  }));
  assert.equal(response.status, 400);
  assert.equal(store.rows.size, 0);

  const valid = await api(request("https://pilot.test/v1/jobs", "POST", {
    prompt: "Summarize public documentation",
    confirmedPublic: true,
  }, { "idempotency-key": "request-key-0001" }));
  assert.equal(valid.status, 202);
  assert.deepEqual(await valid.json(), { id: "job-1", status: "queued" });
  assert.equal(store.rows.get("job-1").ownerId, "user-1");
});

test("returns not found for another user's job to avoid leaking its existence", async () => {
  const store = setupStore([{ $id: "job-2", ownerId: "user-2", status: "queued", version: 1 }]);
  const api = createAppwriteJobsApi({
    authenticate: async () => ({ subjectId: "user-1" }),
    store,
    newId: () => "unused",
  });
  const response = await api(request("https://pilot.test/v1/jobs/job-2"));
  assert.equal(response.status, 404);
});

test("requires explicit public confirmation and valid idempotency key", async () => {
  const store = setupStore();
  const api = createAppwriteJobsApi({
    authenticate: async () => ({ subjectId: "user-1" }),
    store,
    newId: () => "job-1",
  });
  const missingConfirmation = await api(request("https://pilot.test/v1/jobs", "POST", {
    prompt: "public prompt",
  }));
  assert.equal(missingConfirmation.status, 400);
  const missingKey = await api(request("https://pilot.test/v1/jobs", "POST", {
    prompt: "public prompt",
    confirmedPublic: true,
  }));
  assert.equal(missingKey.status, 400);
  assert.deepEqual(await missingKey.json(), { error: "IDEMPOTENCY_KEY_REQUIRED" });
  const invalidKey = await api(request("https://pilot.test/v1/jobs", "POST", {
    prompt: "public prompt",
    confirmedPublic: true,
  }, { "idempotency-key": "x" }));
  assert.equal(invalidKey.status, 400);
});

test("cancellation is owner-scoped and uses optimistic version checks", async () => {
  const store = setupStore([{ $id: "job-1", ownerId: "user-1", status: "queued", version: 1 }]);
  const api = createAppwriteJobsApi({
    authenticate: async () => ({ subjectId: "user-1" }),
    store,
    newId: () => "unused",
  });
  const response = await api(request("https://pilot.test/v1/jobs/job-1", "DELETE"));
  assert.equal(response.status, 202);
  assert.equal(store.rows.get("job-1").cancelRequested, true);
  assert.equal(store.rows.get("job-1").status, "cancellation_requested");
});

test("background worker fails closed without a verified free provider", async () => {
  const store = setupStore([{
    $id: "job-1", ownerId: "user-1", prompt: "public prompt",
    status: "queued", cancelRequested: false, version: 1,
  }]);
  let dispatched = false;
  const result = await runAppwriteCouncilJob({
    jobId: "job-1",
    store,
    dispatchGuard: async () => ({ allowed: false, reason: "BILLING_STATE_UNVERIFIED" }),
    executeCouncil: async () => { dispatched = true; },
  });
  assert.equal(result.started, false);
  assert.equal(result.reason, "FREE_ONLY_BLOCKED");
  assert.equal(dispatched, false);
  assert.equal(store.rows.get("job-1").status, "blocked");
});

test("worker checks cancellation before starting execution", async () => {
  const store = setupStore([{
    $id: "job-1", ownerId: "user-1", prompt: "public prompt",
    status: "queued", cancelRequested: true, version: 1,
  }]);
  let dispatched = false;
  const result = await runAppwriteCouncilJob({
    jobId: "job-1",
    store,
    dispatchGuard: async () => ({ allowed: true }),
    executeCouncil: async () => { dispatched = true; },
  });
  assert.equal(result.reason, "CANCELLED_BEFORE_START");
  assert.equal(dispatched, false);
});

test("worker rechecks cancellation and free eligibility before each provider dispatch", async () => {
  const store = setupStore([{
    $id: "job-1", ownerId: "user-1", prompt: "public prompt",
    status: "queued", cancelRequested: false, version: 1,
  }]);
  let dispatchChecks = 0;
  const result = await runAppwriteCouncilJob({
    jobId: "job-1",
    store,
    dispatchGuard: async () => {
      dispatchChecks += 1;
      return { allowed: true };
    },
    executeCouncil: async ({ assertDispatchAllowed }) => {
      await assertDispatchAllowed();
      return { answer: "done" };
    },
  });
  assert.equal(result.status, "completed");
  assert.equal(dispatchChecks, 2);
  assert.equal(store.rows.get("job-1").status, "completed");
});

test("fails closed when the worker has no dispatch guard", async () => {
  await assert.rejects(() => runAppwriteCouncilJob({
    jobId: "job-1",
    store: setupStore(),
    executeCouncil: async () => "never",
  }), { message: "APPWRITE_JOB_WORKER_DEPENDENCIES_INVALID" });
});


test("worker does not overwrite a cancellation that arrives while council execution is running", async () => {
  const store = setupStore([{
    $id: "job-race",
    ownerId: "user-1",
    prompt: "public prompt",
    status: "queued",
    cancelRequested: false,
    confirmedPublic: true,
    version: 1,
  }]);
  let dispatchChecks = 0;
  const result = await runAppwriteCouncilJob({
    jobId: "job-race",
    store,
    dispatchGuard: async () => {
      dispatchChecks += 1;
      return { allowed: true };
    },
    executeCouncil: async ({ assertDispatchAllowed }) => {
      await assertDispatchAllowed();
      await store.updateJob("job-race", {
        status: "cancellation_requested",
        cancelRequested: true,
        updatedAt: new Date().toISOString(),
      }, { expectedVersion: 2 });
      return { answer: "late completion must not win" };
    },
  });
  assert.deepEqual(result, { started: true, status: "cancelled" });
  assert.equal(dispatchChecks, 2);
  assert.equal(store.rows.get("job-race").status, "cancelled");
  assert.equal(store.rows.get("job-race").cancelRequested, true);
  assert.equal(store.rows.get("job-race").version, 4);
});
