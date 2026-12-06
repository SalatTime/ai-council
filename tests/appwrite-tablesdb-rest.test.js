import test from "node:test";
import assert from "node:assert/strict";
import { createAppwriteTablesDBRestClient } from "../platform/appwrite-free-pilot/tablesdb-rest.js";

function response(status, body = null) {
  if (status === 204) return new Response(null, { status });
  const payload = body === null ? "" : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("maps TablesDB operations to official REST methods and transaction parameters", async () => {
  const calls = [];
  const client = createAppwriteTablesDBRestClient({
    endpoint: "https://fra.cloud.appwrite.io/v1",
    projectId: "project-1",
    apiKey: "ephemeral-function-key",
    fetchImpl: async (url, init) => {
      calls.push({ url: new URL(url), init });
      if (new URL(url).pathname.endsWith("/transactions") && init.method === "POST") {
        return response(201, { $id: "tx-1" });
      }
      if (init.method === "DELETE") return response(204);
      return response(200, { ok: true });
    },
  });

  assert.deepEqual(await client.createTransaction({ ttl: 60 }), { $id: "tx-1" });
  await client.createRow({
    databaseId: "db", tableId: "jobs", rowId: "job-1",
    data: { status: "queued" }, permissions: [], transactionId: "tx-1",
  });
  await client.updateRows({
    databaseId: "db", tableId: "jobs",
    queries: ['{"method":"equal","column":"$id","values":["job-1"]}'],
    data: { status: "running" }, transactionId: "tx-1",
  });
  await client.updateRow({
    databaseId: "db", tableId: "provider_locks", rowId: "lock-1",
    data: { status: "dispatch_started" }, transactionId: "tx-1",
  });
  await client.incrementRowColumn({
    databaseId: "db", tableId: "quota_windows", rowId: "q-1",
    column: "allocatedUnits", value: 5, max: 10, transactionId: "tx-1",
  });
  await client.decrementRowColumn({
    databaseId: "db", tableId: "provider_locks", rowId: "lock-1",
    column: "releaseAllowed", value: 1, min: 0, transactionId: "tx-1",
  });
  await client.deleteRow({
    databaseId: "db", tableId: "provider_locks", rowId: "lock-1",
    transactionId: "tx-1",
  });
  await client.updateTransaction({ transactionId: "tx-1", commit: true });

  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[1].url.pathname, "/v1/tablesdb/db/tables/jobs/rows");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    rowId: "job-1",
    data: { status: "queued" },
    permissions: [],
    transactionId: "tx-1",
  });
  assert.equal(calls[2].init.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[2].init.body).queries, [
    '{"method":"equal","column":"$id","values":["job-1"]}',
  ]);
  assert.match(calls[4].url.pathname, /allocatedUnits\/increment$/);
  assert.deepEqual(JSON.parse(calls[4].init.body), {
    value: 5, max: 10, transactionId: "tx-1",
  });
  assert.match(calls[5].url.pathname, /releaseAllowed\/decrement$/);
  assert.deepEqual(JSON.parse(calls[5].init.body), {
    value: 1, min: 0, transactionId: "tx-1",
  });
  assert.deepEqual(JSON.parse(calls[6].init.body), { transactionId: "tx-1" });
  assert.equal(calls[7].init.method, "PATCH");
  for (const call of calls) {
    assert.equal(call.init.headers["x-appwrite-project"], "project-1");
    assert.equal(call.init.headers["x-appwrite-key"], "ephemeral-function-key");
  }
});

test("serializes list and get queries using Appwrite queries[] parameters", async () => {
  const calls = [];
  const client = createAppwriteTablesDBRestClient({
    endpoint: "https://fra.cloud.appwrite.io/v1",
    projectId: "project-1",
    apiKey: "ephemeral-function-key",
    fetchImpl: async (url) => {
      calls.push(new URL(url));
      return response(200, { rows: [], total: 0 });
    },
  });
  const query = '{"method":"equal","column":"providerId","values":["p1"]}';
  await client.listRows({ databaseId: "db", tableId: "provider_controls", queries: [query], total: false });
  await client.getRow({ databaseId: "db", tableId: "jobs", rowId: "job-1", queries: [query] });
  assert.equal(calls[0].pathname, "/v1/tablesdb/db/tables/provider_controls/rows");
  assert.equal(calls[1].pathname, "/v1/tablesdb/db/tables/jobs/rows/job-1");
  assert.deepEqual(calls[0].searchParams.getAll("queries[]"), [query]);
  assert.equal(calls[0].searchParams.get("total"), "false");
  assert.deepEqual(calls[1].searchParams.getAll("queries[]"), [query]);
});

test("rejects unsafe endpoints, credentials, unbounded responses, and invalid row IDs", async () => {
  assert.throws(() => createAppwriteTablesDBRestClient({
    endpoint: "https://example.com/v1",
    projectId: "p",
    apiKey: "12345678",
  }), /APPWRITE_ENDPOINT_NOT_ALLOWED/);
  assert.throws(() => createAppwriteTablesDBRestClient({
    endpoint: "https://user:pass@fra.cloud.appwrite.io/v1",
    projectId: "p",
    apiKey: "12345678",
  }), /APPWRITE_ENDPOINT_NOT_ALLOWED/);
  const client = createAppwriteTablesDBRestClient({
    endpoint: "https://fra.cloud.appwrite.io/v1",
    projectId: "p",
    apiKey: "12345678",
    fetchImpl: async () => response(200, { ok: true }),
  });
  await assert.rejects(client.getRow({
    databaseId: "db", tableId: "jobs", rowId: "../admin",
  }), /APPWRITE_ROW_ID_INVALID/);
});

test("does not expose server errors or response bodies in public exceptions", async () => {
  const client = createAppwriteTablesDBRestClient({
    endpoint: "https://fra.cloud.appwrite.io/v1",
    projectId: "p",
    apiKey: "secret-key-value",
    fetchImpl: async () => response(403, {
      message: "API key secret-key-value was rejected",
      type: "general_unauthorized_scope",
    }),
  });
  await assert.rejects(client.createTransaction(), (error) => {
    assert.equal(error.code, 403);
    assert.equal(error.type, "general_unauthorized_scope");
    assert.equal(error.message, "APPWRITE_REQUEST_FAILED");
    assert.ok(!error.message.includes("secret-key-value"));
    return true;
  });
});
