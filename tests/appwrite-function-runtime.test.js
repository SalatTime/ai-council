import test from "node:test";
import assert from "node:assert/strict";
import {
  createAppwriteApiFunction,
  createAppwriteWorkerFunction,
} from "../platform/appwrite-free-pilot/function-runtime.js";

const env = {
  APPWRITE_DATABASE_ID: "council-db",
  APPWRITE_JOBS_TABLE_ID: "jobs",
  APPWRITE_IDEMPOTENCY_TABLE_ID: "idempotency",
  APPWRITE_QUOTA_WINDOWS_TABLE_ID: "quota_windows",
  APPWRITE_RESERVATIONS_TABLE_ID: "reservations",
  APPWRITE_PROVIDER_CONTROLS_TABLE_ID: "provider_controls",
  APPWRITE_PROVIDER_LOCKS_TABLE_ID: "provider_locks",
  APPWRITE_PROVIDER_MODELS_TABLE_ID: "provider_models",
};

function context(request) {
  return { req: { raw: request } };
}

test("API Function delegates HTTP jobs to the OIDC-authenticated owner-scoped handler", async () => {
  const rows = new Map();
  const store = {
    async createJob(row, options) {
      rows.set(row.$id, { ...row, options });
      return rows.get(row.$id);
    },
    async getJob(id) { return rows.get(id) ?? null; },
    async updateJob(id, patch) {
      rows.set(id, { ...rows.get(id), ...patch });
      return rows.get(id);
    },
  };
  const handler = createAppwriteApiFunction({
    env,
    storeOverride: store,
    authenticate: async (request) => {
      assert.equal(request.headers.get("authorization"), "Bearer verified-oidc-token");
      return { subjectId: "oidc-owner" };
    },
    newId: () => "job-created-1",
  });
  const request = new Request("https://functions.test/v1/jobs", {
    method: "POST",
    headers: {
      "x-appwrite-trigger": "http",
      "authorization": "Bearer verified-oidc-token",
      "content-type": "application/json",
      "idempotency-key": "request-key-0001",
    },
    body: JSON.stringify({ prompt: "public task", confirmedPublic: true }),
  });
  const response = await handler(context(request));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { id: "job-created-1", status: "queued" });
  assert.equal(rows.get("job-created-1").ownerId, "oidc-owner");
});

test("API Function never accepts non-HTTP execution or caller-supplied owners", async () => {
  let called = false;
  const handler = createAppwriteApiFunction({
    env,
    storeOverride: {
      async createJob() { called = true; },
      async getJob() { return null; },
      async updateJob() {},
    },
    authenticate: async () => ({ subjectId: "trusted-owner" }),
  });
  const eventRequest = new Request("https://functions.test/", {
    method: "POST",
    headers: { "x-appwrite-trigger": "event", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal((await handler(context(eventRequest))).status, 404);
  assert.equal(called, false);

  const request = new Request("https://functions.test/v1/jobs", {
    method: "POST",
    headers: {
      "x-appwrite-trigger": "http",
      "content-type": "application/json",
      "idempotency-key": "request-key-0001",
    },
    body: JSON.stringify({
      prompt: "public task", confirmedPublic: true, ownerId: "attacker",
      providerId: "paid-provider", modelId: "paid-model",
      quotaWindowId: "attacker-quota",
    }),
  });
  const response = await handler(context(request));
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("event worker validates exact TablesDB source, row ID, and rejects public HTTP invocation", async () => {
  let claimed = 0;
  const store = {
    async getJob(id) {
      return {
        $id: id,
        ownerId: "oidc-owner",
        status: "queued",
        prompt: "public task",
        confirmedPublic: true,
        cancelRequested: false,
        version: 1,
        workerLeaseUntilMs: 0,
      };
    },
    async claimJobEvent() { claimed += 1; return { claimed: false, reason: "JOB_ALREADY_CLAIMED" }; },
    async updateJob() {},
  };
  const worker = createAppwriteWorkerFunction({
    env,
    storeOverride: store,
    clock: () => 1000,
  });
  const publicRequest = new Request("https://worker.test/", { method: "POST" });
  assert.equal((await worker(context(publicRequest))).status, 404);

  const wrongSource = new Request("https://worker.test/", {
    method: "POST",
    headers: {
      "x-appwrite-trigger": "event",
      "x-appwrite-event": "tablesdb.other-db.tables.jobs.rows.job-1.create",
      "content-type": "application/json",
    },
    body: JSON.stringify({ $id: "job-1" }),
  });
  assert.equal((await worker(context(wrongSource))).status, 404);

  const mismatch = new Request("https://worker.test/", {
    method: "POST",
    headers: {
      "x-appwrite-trigger": "event",
      "x-appwrite-event": "tablesdb.council-db.tables.jobs.rows.job-1.create",
      "content-type": "application/json",
    },
    body: JSON.stringify({ $id: "job-other" }),
  });
  assert.equal((await worker(context(mismatch))).status, 400);
  assert.equal(claimed, 0);
});

test("duplicate event delivery is acknowledged without re-running the job", async () => {
  let claimCalls = 0;
  let updateCalls = 0;
  const store = {
    async getJob(id) {
      return {
        $id: id, ownerId: "owner", status: "queued",
        prompt: "public task", confirmedPublic: true,
        cancelRequested: false, version: 1,
      };
    },
    async claimJobEvent() {
      claimCalls += 1;
      return { claimed: false, reason: "JOB_ALREADY_CLAIMED" };
    },
    async updateJob() { updateCalls += 1; },
  };
  const worker = createAppwriteWorkerFunction({
    env, storeOverride: store, clock: () => 1000,
  });
  const createRequest = () => new Request("https://worker.test/", {
    method: "POST",
    headers: {
      "x-appwrite-trigger": "event",
      "x-appwrite-event": "tablesdb.council-db.tables.jobs.rows.job-1.create",
      "content-type": "application/json",
    },
    body: JSON.stringify({ $id: "job-1" }),
  });
  const first = await worker(context(createRequest()));
  const second = await worker(context(createRequest()));
  assert.deepEqual(await first.json(), {
    accepted: true, duplicate: true, reason: "JOB_ALREADY_CLAIMED",
  });
  assert.deepEqual(await second.json(), {
    accepted: true, duplicate: true, reason: "JOB_ALREADY_CLAIMED",
  });
  assert.equal(claimCalls, 2);
  assert.equal(updateCalls, 0);
});

test("event worker blocks the production job before any Council execution", async () => {
  let executed = 0;
  let status = "queued";
  const expectedVersions = [];
  const store = {
    async getJob(id) {
      return {
        $id: id, ownerId: "owner", status, prompt: "public task",
        confirmedPublic: true, cancelRequested: false,
        version: status === "queued" ? 2 : 3,
      };
    },
    async claimJobEvent({ jobId }) {
      return {
        claimed: true,
        claimId: "worker-claim",
        job: {
          $id: jobId, ownerId: "owner", status: "queued",
          prompt: "public task", confirmedPublic: true,
          cancelRequested: false, version: 2,
        },
      };
    },
    async updateJob(id, patch, options) {
      expectedVersions.push(options.expectedVersion);
      status = patch.status;
      return { $id: id, ...patch, status, version: options.expectedVersion + 1 };
    },
  };
  const worker = createAppwriteWorkerFunction({
    env,
    storeOverride: store,
    clock: () => 1000,
    executeCouncilOverride: async () => {
      executed += 1;
      throw new Error("FREE_ONLY_BLOCKED");
    },
  });
  const request = new Request("https://worker.test/", {
    method: "POST",
    headers: {
      "x-appwrite-trigger": "event",
      "x-appwrite-event": "tablesdb.council-db.tables.jobs.rows.job-1.create",
      "content-type": "application/json",
    },
    body: JSON.stringify({ $id: "job-1" }),
  });
  const response = await worker(context(request));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), {
    accepted: true, jobId: "job-1", status: "blocked", dispatch: "disabled",
  });
  assert.equal(executed, 1);
  assert.deepEqual(expectedVersions, [2, 3]);
  assert.equal(status, "blocked");
});
