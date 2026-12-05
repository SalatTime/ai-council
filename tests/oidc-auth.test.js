import test from "node:test";
import assert from "node:assert/strict";
import { createOidcAuthenticator } from "../src/oidc-auth.js";

const ISSUER = "https://identity.example.test/";
const AUDIENCE = "ai-council-api";
const JWKS_URL = "https://identity.example.test/.well-known/jwks.json";
const NOW = Date.parse("2026-12-04T21:30:00.000Z");
const KEY_ID = "council-test-key";

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const publicJwk = {
  ...await crypto.subtle.exportKey("jwk", pair.publicKey),
  kid: KEY_ID,
  alg: "RS256",
  use: "sig",
  key_ops: ["verify"],
};

function base64url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function signedToken(claimOverrides = {}, headerOverrides = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: KEY_ID, ...headerOverrides };
  const claims = {
    iss: ISSUER,
    sub: "user-123",
    aud: AUDIENCE,
    azp: "native-mobile-client-id",
    iat: Math.floor(NOW / 1000) - 30,
    exp: Math.floor(NOW / 1000) + 300,
    ...claimOverrides,
  };
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedClaims = base64url(JSON.stringify(claims));
  const signingInput = encodedHeader + "." + encodedClaims;
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    pair.privateKey,
    new TextEncoder().encode(signingInput),
  ));
  return signingInput + "." + base64url(signature);
}

function request(token) {
  return new Request("https://council.example/v1/respond", {
    method: "POST",
    headers: { authorization: "Bearer " + token },
  });
}

function authenticator(fetchImpl, cache = new Map()) {
  return createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
    allowedSubjects: ["user-123"],
    allowedClientIds: ["native-mobile-client-id"],
    fetchImpl,
    now: () => NOW,
    cache,
  });
}

function jwksResponse(keys = [publicJwk]) {
  return new Response(JSON.stringify({ keys }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
  });
}

test("verifies a signed RS256 access token and caches the trusted JWKS", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async (url, options) => {
    fetchCalls += 1;
    assert.equal(url, JWKS_URL);
    assert.equal(options.redirect, "error");
    return jwksResponse();
  });
  const token = await signedToken();
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 1);
});

test("accepts a matching API audience in a multi-audience token", async () => {
  const verify = authenticator(async () => jwksResponse());
  const token = await signedToken({
    aud: [AUDIENCE, ISSUER + "userinfo"],
    azp: "native-mobile-client-id",
  });
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
});

test("rejects unapproved or missing OIDC client identity before fetching JWKS", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse();
  });
  assert.equal(await verify(request(await signedToken({ azp: "another-client-id" }))), null);
  assert.equal(await verify(request(await signedToken({ azp: undefined }))), null);
  assert.deepEqual(await verify(request(await signedToken({
    azp: undefined,
    client_id: "native-mobile-client-id",
  }))), { subjectId: "user-123" });
  assert.equal(fetchCalls, 1);
});

test("rejects invalid audience and issuer before fetching public keys", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse();
  });
  assert.equal(await verify(request(await signedToken({ aud: "another-api" }))), null);
  assert.equal(await verify(request(await signedToken({ iss: "https://attacker.test/" }))), null);
  assert.equal(fetchCalls, 0);
});

test("rejects expired, stale, future-issued and overlong access tokens", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse();
  });
  const nowSeconds = Math.floor(NOW / 1000);
  assert.equal(await verify(request(await signedToken({ exp: nowSeconds - 1 }))), null);
  assert.equal(await verify(request(await signedToken({ iat: nowSeconds + 120 }))), null);
  assert.equal(await verify(request(await signedToken({ iat: nowSeconds - 3601 }))), null);
  assert.equal(await verify(request(await signedToken({
    iat: nowSeconds - 10,
    exp: nowSeconds + 3601,
  }))), null);
  assert.equal(fetchCalls, 0);
});

test("rejects unsupported algorithms, malformed compact tokens and tampered signatures", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse();
  });
  assert.equal(await verify(request(await signedToken({}, { alg: "none" }))), null);
  assert.equal(await verify(request(await signedToken({}, { typ: "JWT-malicious" }))), null);
  assert.equal(await verify(request("not-a-jwt")), null);

  const token = await signedToken();
  const segments = token.split(".");
  const replacement = segments[2][0] === "A" ? "B" : "A";
  assert.equal(await verify(request(segments[0] + "." + segments[1] + "." + replacement + segments[2].slice(1))), null);
  assert.equal(fetchCalls, 1);
});

test("fails closed when the identity provider JWKS endpoint is unavailable", async () => {
  const verify = authenticator(async () => {
    throw new Error("network unavailable");
  });
  await assert.rejects(
    verify(request(await signedToken())),
    /OIDC_JWKS_UNAVAILABLE/,
  );
});

test("requires HTTPS issuer and trusted JWKS configuration", () => {
  assert.throws(() => createOidcAuthenticator({
    issuer: "http://identity.example.test/",
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
  }), /HTTPS/);
  assert.throws(() => createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: "https://user:pass@identity.example.test/keys",
  }), /HTTPS/);
});


test("rejects a valid token from a subject outside the explicit owner allow-list", async () => {
  let fetchCalls = 0;
  const verify = createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
    allowedSubjects: ["the-approved-owner"],
    allowedClientIds: ["native-mobile-client-id"],
    fetchImpl: async () => {
      fetchCalls += 1;
      return jwksResponse();
    },
    now: () => NOW,
    cache: new Map(),
  });
  assert.equal(await verify(request(await signedToken())), null);
  assert.equal(fetchCalls, 0);
});

test("refuses to start without an explicit OIDC subject allow-list", () => {
  assert.throws(() => createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
  }), /allow-list/);
  assert.throws(() => createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
    allowedSubjects: ["user-123"],
  }), /client ID allow-list/);
});


test("does not cache JWKS when the provider sends no-store or no-cache", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  });
  const token = await signedToken();
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 2);
});


test("requires the JWKS endpoint to share the issuer origin", () => {
  assert.throws(() => createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: "https://attacker.example/.well-known/jwks.json",
    allowedSubjects: ["user-123"],
  }), /trusted HTTPS/);
});

test("bounds JWKS fetch duration and aborts a stalled identity-provider request", async () => {
  let capturedSignal;
  const verify = createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
    allowedSubjects: ["user-123"],
    allowedClientIds: ["native-mobile-client-id"],
    fetchTimeoutMs: 20,
    fetchImpl: async (_url, options) => {
      capturedSignal = options.signal;
      return new Promise(() => {});
    },
    now: () => NOW,
    cache: new Map(),
  });

  await assert.rejects(
    verify(request(await signedToken())),
    /OIDC_JWKS_UNAVAILABLE/,
  );
  assert.equal(capturedSignal.aborted, true);
});

test("rejects oversized JWKS while streaming and cancels the response body", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(128 * 1024 + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const verify = authenticator(async () => new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  }));

  await assert.rejects(
    verify(request(await signedToken())),
    /OIDC_JWKS_INVALID/,
  );
  assert.equal(cancelled, true);
});
