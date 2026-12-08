import test from "node:test";
import assert from "node:assert/strict";
import { AppwriteError, ConfigurationError, Query, createAppwriteClient, isAppwriteConfigured } from "../js/appwrite.js";
import { createAppwriteStore } from "../js/appwrite-store.js";
import { mergeConfig } from "../js/config.js";
import { ownerPermissions } from "../js/permissions.js";
import { validProvider, validSubmission } from "./helpers.js";

function configuredConfig(overrides = {}) {
  return mergeConfig({
    mode: "appwrite",
    appwrite: {
      endpoint: "https://cloud.appwrite.io/v1",
      projectId: "matchbrieftest",
      databaseId: "matchbrief",
    },
    ...overrides,
  });
}

function fakeFetch(sequence = []) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const next = sequence.shift() || { status: 200, body: {} };
    return new Response(JSON.stringify(next.body), {
      status: next.status || 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl };
}

test("configuration detection rejects placeholders and accepts a real endpoint", () => {
  assert.equal(isAppwriteConfigured(mergeConfig()), false);
  assert.equal(isAppwriteConfigured(mergeConfig({ appwrite: { endpoint: "https://cloud.appwrite.io/v1", projectId: "your-project", databaseId: "matchbrief" } })), false);
  assert.equal(isAppwriteConfigured(configuredConfig()), true);
});

test("client refuses to start without configuration", () => {
  assert.throws(() => createAppwriteClient({ config: mergeConfig() }), (error) => error instanceof ConfigurationError);
});

test("account requests use the project header and never an API key", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: { $id: "user_1", email: "a@b.example" } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  const account = await client.account.create({ email: "a@b.example", password: "a-long-password", name: "A" });
  assert.equal(account.$id, "user_1");
  const headers = calls[0].init.headers;
  assert.equal(headers["X-Appwrite-Project"], "matchbrieftest");
  assert.equal(headers["X-Appwrite-Key"], undefined);
  assert.equal(headers["X-Appwrite-API-Key"], undefined);
  assert.equal(calls[0].init.credentials, "include");
});

test("email session and current account requests use the expected paths", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: { $id: "session" } }, { body: { $id: "user_1", labels: ["admin"] } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  await client.account.createEmailSession({ email: "a@b.example", password: "secret" });
  const account = await client.account.get();
  assert.equal(calls[0].url, "https://cloud.appwrite.io/v1/account/sessions/email");
  assert.equal(calls[1].url, "https://cloud.appwrite.io/v1/account");
  assert.deepEqual(account.labels, ["admin"]);
});

test("get account returns null for a 401", async () => {
  const { fetchImpl } = fakeFetch([{ status: 401, body: { message: "Unauthorized", code: 401 } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  assert.equal(await client.account.get(), null);
});

test("query builder encodes Appwrite query objects", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: { documents: [] } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  await client.databases.listDocuments("providers", [Query.equal("verificationStatus", "verified"), Query.limit(3)]);
  const url = calls[0].url;
  assert.match(url, /\/databases\/matchbrief\/collections\/mb_providers\/documents\?/);
  assert.match(url, /queries\[\]=/);
  const decoded = decodeURIComponent(url);
  assert.match(decoded, /"method":"equal"/);
  assert.match(decoded, /"attribute":"verificationStatus"/);
});

test("document creation sends explicit document permissions", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: { $id: "doc_1" } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  await client.databases.createDocument("profiles", { userId: "user_1" }, { permissions: ownerPermissions("user_1") });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.documentId, "unique()");
  assert.deepEqual(body.permissions, ['read("user:user_1")', 'update("user:user_1")', 'delete("user:user_1")']);
});

test("function execution parses a JSON response body", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: { responseBody: JSON.stringify({ ok: true, matches: [] }) } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  const result = await client.functions.execute("api", { action: "create_buyer_request" });
  assert.deepEqual(result, { ok: true, matches: [] });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(JSON.parse(body.body).action, "create_buyer_request");
  assert.equal(body.async, false);
});

test("Appwrite errors are surfaced without leaking secrets", async () => {
  const { fetchImpl } = fakeFetch([{ status: 403, body: { message: "Not authorized", code: 403, type: "user_unauthorized" } }]);
  const client = createAppwriteClient({ config: configuredConfig(), fetchImpl });
  await assert.rejects(() => client.databases.getDocument("providers", "doc_1"), (error) => {
    assert.ok(error instanceof AppwriteError);
    assert.equal(error.status, 403);
    assert.equal(error.type, "user_unauthorized");
    return true;
  });
});

function fakeClient({ documents = [] } = {}) {
  const calls = [];
  return {
    calls,
    account: {
      async get() {
        return { $id: "user_1", email: "a@b.example", name: "A", labels: [] };
      },
      async create() { calls.push(["account.create"]); return { $id: "user_1" }; },
      async createEmailSession() { calls.push(["account.session"]); return { $id: "session" }; },
      async deleteCurrentSession() { calls.push(["account.logout"]); return null; },
      async createRecovery() { calls.push(["account.recovery"]); return null; },
      async updateRecovery() { calls.push(["account.updateRecovery"]); return null; },
    },
    databases: {
      async createDocument(collection, data, options) {
        calls.push(["createDocument", collection, data, options]);
        return { $id: "doc_1", ...data };
      },
      async updateDocument(collection, id, data, options) {
        calls.push(["updateDocument", collection, id, data, options]);
        return { $id: id, ...data };
      },
      async listDocuments(collection) {
        calls.push(["listDocuments", collection]);
        return { documents: documents.filter((doc) => doc.collection === collection).map(({ collection: _c, ...doc }) => doc) };
      },
      async deleteDocument(collection, id) {
        calls.push(["deleteDocument", collection, id]);
        return null;
      },
    },
    functions: {
      async execute(key, payload) {
        calls.push(["execute", key, payload]);
        return { ok: true };
      },
    },
  };
}

test("Appwrite store fails closed for matching when the protected function is disabled", async () => {
  const client = fakeClient();
  const store = createAppwriteStore({ config: configuredConfig(), client });
  const result = await store.createBuyerRequest(validSubmission);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "MATCHING_DISABLED");
  assert.equal(client.calls.some(([name]) => name === "createDocument"), false);
});

test("Appwrite store fails closed for contact sharing and intro actions", async () => {
  const store = createAppwriteStore({ config: configuredConfig(), client: fakeClient() });
  await assert.rejects(() => store.expressInterest("opp_1"), (error) => error.code === "FUNCTION_DISABLED");
  await assert.rejects(() => store.approveIntro("intro_1"), (error) => error.code === "CONTACT_UNLOCK_DISABLED");
  await assert.rejects(() => store.getAdminData(), (error) => error.code === "FUNCTION_DISABLED");
});

test("Appwrite store reports payments disabled", async () => {
  const store = createAppwriteStore({ config: configuredConfig(), client: fakeClient() });
  const result = await store.requestPlanChange("growth");
  assert.equal(result.ok, false);
  assert.equal(result.code, "PAYMENTS_DISABLED");
});

test("provider profile writes stay in the private providers collection", async () => {
  const client = fakeClient();
  const store = createAppwriteStore({ config: configuredConfig(), client });
  const result = await store.submitProviderProfile(validProvider);
  assert.equal(result.ok, true);
  assert.equal(result.status, "pending");
  const write = client.calls.find(([name]) => name === "createDocument");
  assert.equal(write[1], "providers");
  assert.equal(write[2].ownerUserId, "user_1");
  assert.deepEqual(write[3].permissions, ['read("user:user_1")', 'update("user:user_1")', 'delete("user:user_1")']);
  assert.equal(client.calls.some(([name, collection]) => name === "createDocument" && collection === "providerDirectory"), false);
});

test("public directory reads only verified provider documents", async () => {
  const client = fakeClient({ documents: [] });
  const store = createAppwriteStore({ config: configuredConfig(), client });
  const providers = await store.listProviderDirectory({ category: "web_development" });
  assert.deepEqual(providers, []);
  const read = client.calls.find(([name]) => name === "listDocuments");
  assert.equal(read[1], "providerDirectory");
});
