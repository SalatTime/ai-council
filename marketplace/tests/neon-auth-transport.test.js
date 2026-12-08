import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createNeonAuthClient } from "../js/neon-auth.js";
import { createNeonDataClient } from "../js/neon-data.js";

/*
 * Auth transport contract, exercised against a stub fetch.
 *
 * Scope: this asserts what the client code does with the provider contract
 * (which requests it makes, where the JWT lives, when it refreshes, how it fails
 * closed). It cannot observe what the live Neon Auth endpoint emits: cookie
 * flags, CORS headers and third-party-cookie behaviour stay NOT VERIFIED.
 */

const AUTH_URL = "https://ep-test-123.neonauth.example/db/auth";
const DATA_URL = "https://ep-test-123.apirest.example/db/rest/v1";

function jwt(expSeconds, subject = "user-1") {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "EdDSA", typ: "JWT" })}.${encode({ sub: subject, exp: expSeconds })}.signature`;
}

function futureJwt(seconds = 600, subject = "user-1") {
  return jwt(Math.floor(Date.now() / 1000) + seconds, subject);
}

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function stubAuth(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^.*\/auth/, "");
    calls.push({ path, init });
    const handler = routes[path];
    if (!handler) throw new Error(`unexpected auth call ${path}`);
    return handler(init);
  };
  return { calls, fetchImpl };
}

test("sign-in keeps the JWT in memory and never in storage or the URL", async () => {
  const token = futureJwt();
  const { calls, fetchImpl } = stubAuth({
    "/sign-in/email": () =>
      jsonResponse({ user: { id: "user-1", email: "u@example.test" }, session: { id: "s1" } }, { headers: { "set-auth-jwt": token } }),
  });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  const result = await auth.signIn({ email: "u@example.test", password: "x" });

  assert.equal(result.ok, true);
  assert.equal(await auth.getAccessToken(), token, "the captured header becomes the bearer token");
  assert.equal(calls.length, 1, "no extra session round trip when the header is present");
  assert.equal(calls[0].init.credentials, "include", "the auth request is credentialed for the session cookie");
  assert.equal(String(calls[0].init.body).includes(token), false, "the JWT is not sent back to the auth endpoint");
});

test("the JWT is refreshed through get-session only when it is near expiry", async () => {
  let clock = 1_000_000;
  let sessions = 0;
  const first = jwt(clock / 1000 + 600);
  const second = jwt(clock / 1000 + 1200);
  const { calls, fetchImpl } = stubAuth({
    "/sign-in/email": () => jsonResponse({ user: { id: "user-1" }, session: { id: "s1" } }, { headers: { "set-auth-jwt": first } }),
    "/get-session": () => {
      sessions += 1;
      return jsonResponse({ user: { id: "user-1" }, session: { id: "s1" } }, { headers: { "set-auth-jwt": second } });
    },
  });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl, now: () => clock });
  await auth.signIn({ email: "u@example.test", password: "x" });

  assert.equal(await auth.getAccessToken(), first);
  assert.equal(sessions, 0, "a valid token is reused without a network call");

  clock += 580_000; // inside the 30 s safety margin
  assert.equal(await auth.getAccessToken(), second);
  assert.equal(sessions, 1, "the session is re-read once the token is about to expire");
  assert.equal(calls.at(-1).path, "/get-session");
});

test("a 401 on get-session clears the token and fails closed", async () => {
  const token = futureJwt();
  const { fetchImpl } = stubAuth({
    "/sign-in/email": () => jsonResponse({ user: { id: "user-1" }, session: { id: "s1" } }, { headers: { "set-auth-jwt": token } }),
    "/get-session": () => jsonResponse({ message: "Unauthorized" }, { status: 401 }),
  });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await auth.signIn({ email: "u@example.test", password: "x" });
  assert.equal(await auth.getAccessToken(), token);

  assert.equal(await auth.getSession(), null);
  assert.equal(await auth.getAccessToken(), null, "no stale token survives a rejected session");
});

test("a non-JWT session token is never used as a bearer token", async () => {
  const token = futureJwt();
  let sessions = 0;
  const { fetchImpl } = stubAuth({
    // Better Auth returns the opaque session token in the body; only the
    // set-auth-jwt header carries the JWT.
    "/sign-in/email": () => jsonResponse({ user: { id: "user-1" }, token: "opaque-session-token" }),
    "/get-session": () => {
      sessions += 1;
      return jsonResponse({ user: { id: "user-1" }, session: { id: "s1" } }, { headers: { "set-auth-jwt": token } });
    },
  });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await auth.signIn({ email: "u@example.test", password: "x" });
  assert.equal(sessions, 1, "the client falls back to get-session instead of trusting the opaque token");
  assert.equal(await auth.getAccessToken(), token);
});

test("a response without set-auth-jwt never invents a token", async () => {
  const { fetchImpl } = stubAuth({
    "/sign-in/email": () => jsonResponse({ user: { id: "user-1" } }),
    "/get-session": () => jsonResponse(null),
  });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await assert.rejects(() => auth.signIn({ email: "u@example.test", password: "x" }), (error) => error.code === "EMAIL_NOT_VERIFIED");
  assert.equal(await auth.getAccessToken(), null);
});

test("sign-out clears the in-memory token even when the endpoint fails", async () => {
  const token = futureJwt();
  const { fetchImpl } = stubAuth({
    "/sign-in/email": () => jsonResponse({ user: { id: "user-1" }, session: { id: "s1" } }, { headers: { "set-auth-jwt": token } }),
    "/sign-out": () => {
      throw new TypeError("network down");
    },
    "/get-session": () => jsonResponse(null),
  });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await auth.signIn({ email: "u@example.test", password: "x" });
  await assert.rejects(() => auth.signOut(), /network down/);
  assert.equal(await auth.getAccessToken(), null, "the token is cleared in the finally block");

  const dataCalls = [];
  const data = createNeonDataClient({
    dataApiUrl: DATA_URL,
    getToken: () => auth.getAccessToken(),
    fetchImpl: async (url, init) => {
      dataCalls.push({ url, init });
      return jsonResponse([]);
    },
  });
  await assert.rejects(() => data.rpc("buyer_requests", {}), (error) => error.code === "AUTH_REQUIRED");
  assert.equal(dataCalls.length, 0, "no unauthenticated Data API request is sent");
});

test("the anonymous token is requested without credentials", async () => {
  const token = futureJwt(600, "anon");
  const { calls, fetchImpl } = stubAuth({ "/token/anonymous": () => jsonResponse({ token }) });
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  assert.equal(await auth.getAnonymousToken(), token);
  assert.equal(calls[0].init.credentials, "omit", "no cookie is attached to the anonymous token request");
});

test("Data API calls are bearer-only and never credentialed", async () => {
  const calls = [];
  const data = createNeonDataClient({
    dataApiUrl: DATA_URL,
    getToken: async () => "jwt-token",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse([]);
    },
  });
  await data.rpc("provider_opportunities_feed", {});
  assert.equal(calls[0].init.headers.Authorization, "Bearer jwt-token");
  assert.equal(calls[0].init.credentials, "omit", "the Data API never receives the auth cookie");
});

test("the Neon client modules never touch browser storage, cookies or the URL", async () => {
  const files = ["neon-auth.js", "neon-data.js", "neon-store.js"];
  for (const file of files) {
    const source = await readFile(new URL(`../js/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage\.|sessionStorage\.|indexedDB\./, file);
    assert.doesNotMatch(source, /document\.cookie\s*=/, file);
    assert.doesNotMatch(source, /location\.(href|search|hash)\s*=/, file);
    assert.doesNotMatch(source, /[?&]token=/, file);
  }
});
