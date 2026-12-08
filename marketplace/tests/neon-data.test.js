import test from "node:test";
import assert from "node:assert/strict";
import { createNeonDataClient, isNeonDataConfigured, NeonDataConfigurationError, NeonDataError } from "../js/neon-data.js";

const DATA_URL = "https://ep-winter-pond-bhi21lol.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1";

function fakeFetch(sequence = []) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const next = sequence.shift() || { status: 200, body: [] };
    return new Response(JSON.stringify(next.body), {
      status: next.status || 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl };
}

test("data API configuration requires the public https REST URL", () => {
  assert.equal(isNeonDataConfigured(DATA_URL), true);
  assert.equal(isNeonDataConfigured("postgres://user:pass@host/db"), false);
  assert.throws(() => createNeonDataClient({ dataApiUrl: "" }), (error) => error instanceof NeonDataConfigurationError);
});

test("authenticated RPC sends the JWT and never a database URL", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: { ok: true } }]);
  const data = createNeonDataClient({ dataApiUrl: DATA_URL, getToken: async () => "jwt-token", fetchImpl });
  const result = await data.rpc("buyer_requests", {});
  assert.deepEqual(result, { ok: true });
  assert.equal(calls[0].url, `${DATA_URL}/rpc/buyer_requests`);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer jwt-token");
  assert.equal(calls[0].init.headers["Content-Profile"], "matchbrief");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(JSON.parse(calls[0].init.body) && true, true);
});

test("missing JWT fails closed with AUTH_REQUIRED and performs no request", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = createNeonDataClient({ dataApiUrl: DATA_URL, getToken: async () => null, fetchImpl });
  await assert.rejects(() => data.rpc("buyer_requests", {}), (error) => error instanceof NeonDataError && error.code === "AUTH_REQUIRED");
  assert.equal(calls.length, 0);
});

test("network failure is reported as BACKEND_UNAVAILABLE", async () => {
  const data = createNeonDataClient({
    dataApiUrl: DATA_URL,
    getToken: async () => "jwt-token",
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  await assert.rejects(
    () => data.rpc("buyer_requests", {}),
    (error) => error instanceof NeonDataError && error.code === "BACKEND_UNAVAILABLE",
  );
});

test("PostgREST errors preserve status, code, message and detail", async () => {
  const { fetchImpl } = fakeFetch([
    { status: 403, body: { message: "FORBIDDEN", details: "This brief does not belong to your account.", code: "42501" } },
  ]);
  const data = createNeonDataClient({ dataApiUrl: DATA_URL, getToken: async () => "jwt-token", fetchImpl });
  await assert.rejects(() => data.rpc("approve_intro", { p_intro_id: "x" }), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.message, "FORBIDDEN");
    assert.equal(error.details, "This brief does not belong to your account.");
    assert.equal(error.code, "42501");
    return true;
  });
});

test("public reads use a Neon anonymous JWT and the matchbrief schema", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: [] }]);
  const data = createNeonDataClient({
    dataApiUrl: DATA_URL,
    getToken: async () => null,
    getAnonymousToken: async () => "anonymous-jwt",
    fetchImpl,
  });
  const result = await data.rpc("public_provider_directory", {}, { auth: false });
  assert.deepEqual(result, []);
  assert.equal(calls[0].init.headers.Authorization, "Bearer anonymous-jwt");
  assert.equal(calls[0].init.headers["Content-Profile"], "matchbrief");
});

test("public reads fail closed when Neon cannot issue an anonymous JWT", async () => {
  const { calls, fetchImpl } = fakeFetch();
  const data = createNeonDataClient({
    dataApiUrl: DATA_URL,
    getToken: async () => null,
    getAnonymousToken: async () => null,
    fetchImpl,
  });
  await assert.rejects(
    () => data.rpc("public_provider_directory", {}, { auth: false }),
    (error) => error instanceof NeonDataError && error.code === "ANONYMOUS_ACCESS_UNAVAILABLE",
  );
  assert.equal(calls.length, 0);
});

test("select builds PostgREST filters without exposing secrets", async () => {
  const { calls, fetchImpl } = fakeFetch([{ body: [] }]);
  const data = createNeonDataClient({ dataApiUrl: DATA_URL, getToken: async () => "jwt-token", fetchImpl });
  await data.select("providers", {
    columns: "id,name",
    filters: { verification_status: "verified", id: { in: ["a", "b"] } },
    order: "name.asc",
    limit: 5,
  });
  const url = decodeURIComponent(calls[0].url);
  assert.equal(calls[0].init.headers["Accept-Profile"], "matchbrief");
  assert.match(url, /select=id,name/);
  assert.match(url, /verification_status=eq\.verified/);
  assert.match(url, /id=in\.\(a,b\)/);
  assert.match(url, /order=name\.asc/);
  assert.match(url, /limit=5/);
});
