import test from "node:test";
import assert from "node:assert/strict";
import { createOidcAuthenticator } from "../src/oidc-auth.js";

const ISSUER = "https://identity.example.test/";
const AUDIENCE = "ai-council-api";
const JWKS_URL = "https://identity.example.test/.well-known/jwks.json";
const NOW = Date.parse("2026-12-04T21:30:00.000Z");
const KEY_ID = "council-test-key";
const ROTATION_KEY_ID = "council-rotation-key";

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

const rotationPair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const rotationPublicJwk = {
  ...await crypto.subtle.exportKey("jwk", rotationPair.publicKey),
  kid: ROTATION_KEY_ID,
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

async function signedToken(claimOverrides = {}, headerOverrides = {}, options = {}) {
  const signingPair = options.pair || pair;
  const kid = options.kid || KEY_ID;
  const nowMs = options.nowMs ?? NOW;
  const header = { alg: "RS256", typ: "JWT", kid, ...headerOverrides };
  const claims = {
    iss: ISSUER,
    sub: "user-123",
    aud: AUDIENCE,
    azp: "native-mobile-client-id",
    iat: Math.floor(nowMs / 1000) - 30,
    exp: Math.floor(nowMs / 1000) + 300,
    ...claimOverrides,
  };
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedClaims = base64url(JSON.stringify(claims));
  const signingInput = encodedHeader + "." + encodedClaims;
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    signingPair.privateKey,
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

function authenticator(fetchImpl, cache = new Map(), now = () => NOW, fetchTimeoutMs) {
  return createOidcAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUrl: JWKS_URL,
    allowedSubjects: ["user-123"],
    allowedClientIds: ["native-mobile-client-id"],
    fetchImpl,
    now,
    cache,
    fetchTimeoutMs,
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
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


test("does not cache JWKS beyond the minimum interval when the provider sends no-store", async () => {
  let fetchCalls = 0;
  let clock = NOW;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  }, new Map(), () => clock);
  const token = await signedToken({}, {}, { nowMs: clock });
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  clock += 1_001;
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

test("bounds four unknown-kid requests with a cold cache to a single JWKS fetch", async () => {
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse();
  });
  const token = await signedToken({}, { kid: "unknown-key" });
  const results = [];
  for (let index = 0; index < 4; index += 1) {
    results.push(await verify(request(token)));
  }
  assert.deepEqual(results, [null, null, null, null]);
  assert.equal(fetchCalls, 1);
});

test("limits four unknown-kid requests against a warm cache to one refresh", async () => {
  let fetchCalls = 0;
  let clock = NOW;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse();
  }, new Map(), () => clock);
  assert.deepEqual(
    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
    { subjectId: "user-123" },
  );
  const token = await signedToken({}, { kid: "unknown-key" }, { nowMs: clock + 2_000 });
  const results = [];
  for (let index = 0; index < 4; index += 1) {
    clock += 1_000;
    results.push(await verify(request(token)));
  }
  assert.deepEqual(results, [null, null, null, null]);
  assert.equal(fetchCalls, 2);
});

test("coalesces concurrent cold-start JWKS fetches for the same URL", async () => {
  const gate = deferred();
  let fetchCalls = 0;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    await gate.promise;
    return jwksResponse();
  });
  const token = await signedToken({}, { kid: "unknown-key" });
  const pending = Array.from({ length: 8 }, () => verify(request(token)));
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  assert.deepEqual(await Promise.all(pending), Array(8).fill(null));
  assert.equal(fetchCalls, 1);
});

test("coalesces concurrent unknown-kid refreshes for the same URL", async () => {
  const gate = deferred();
  let fetchCalls = 0;
  let clock = NOW;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) return jwksResponse();
    await gate.promise;
    return jwksResponse();
  }, new Map(), () => clock);
  assert.deepEqual(
    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
    { subjectId: "user-123" },
  );
  clock += 2_000;
  const token = await signedToken({}, { kid: "unknown-key" }, { nowMs: clock });
  const pending = Array.from({ length: 8 }, () => verify(request(token)));
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  assert.deepEqual(await Promise.all(pending), Array(8).fill(null));
  assert.equal(fetchCalls, 2);
});

test("keeps in-flight coalescing scoped to each JWKS URL", async () => {
  const cache = new Map();
  const otherIssuer = "https://other-identity.example.test/";
  const otherJwksUrl = otherIssuer + ".well-known/jwks.json";
  const gateA = deferred();
  const gateB = deferred();
  let fetchesA = 0;
  let fetchesB = 0;
  const verifyA = authenticator(async () => {
    fetchesA += 1;
    await gateA.promise;
    return jwksResponse();
  }, cache);
  const verifyB = createOidcAuthenticator({
    issuer: otherIssuer,
    audience: AUDIENCE,
    jwksUrl: otherJwksUrl,
    allowedSubjects: ["user-123"],
    allowedClientIds: ["native-mobile-client-id"],
    fetchImpl: async () => {
      fetchesB += 1;
      await gateB.promise;
      return jwksResponse();
    },
    now: () => NOW,
    cache,
  });
  const pendingA = verifyA(request(await signedToken()));
  const pendingB = verifyB(request(await signedToken({ iss: otherIssuer })));
  await new Promise((resolve) => setImmediate(resolve));
  gateA.resolve();
  gateB.resolve();
  assert.deepEqual(await pendingA, { subjectId: "user-123" });
  assert.deepEqual(await pendingB, { subjectId: "user-123" });
  assert.equal(fetchesA, 1);
  assert.equal(fetchesB, 1);
});

test("refetches after cache expiry and accepts a rotated signing key", async () => {
  let fetchCalls = 0;
  let keys = [publicJwk];
  let clock = NOW;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse(keys);
  }, new Map(), () => clock);
  assert.deepEqual(
    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
    { subjectId: "user-123" },
  );

  keys = [rotationPublicJwk];
  clock += 301_000;
  const rotated = await signedToken(
    {}, {}, { pair: rotationPair, kid: ROTATION_KEY_ID, nowMs: clock },
  );
  assert.deepEqual(await verify(request(rotated)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 2);
});

test("allows one warm-cache refresh for a legitimate rotated key and throttles more", async () => {
  let fetchCalls = 0;
  let keys = [publicJwk];
  let clock = NOW;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    return jwksResponse(keys);
  }, new Map(), () => clock);
  assert.deepEqual(
    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
    { subjectId: "user-123" },
  );

  keys = [rotationPublicJwk];
  clock += 2_000;
  const rotated = await signedToken(
    {}, {}, { pair: rotationPair, kid: ROTATION_KEY_ID, nowMs: clock },
  );
  assert.deepEqual(await verify(request(rotated)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 2);

  clock += 1_000;
  const unknown = await signedToken({}, { kid: "unknown-key" }, { nowMs: clock });
  assert.equal(await verify(request(unknown)), null);
  assert.equal(fetchCalls, 2);
});

test("backs off after a JWKS failure and recovers without retrying early", async () => {
  let fetchCalls = 0;
  let clock = NOW;
  let failing = true;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    if (failing) throw new Error("network unavailable");
    return jwksResponse();
  }, new Map(), () => clock);
  const token = await signedToken({}, {}, { nowMs: clock });

  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
  assert.equal(fetchCalls, 1);

  failing = false;
  clock += 5_001;
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 2);
});

test("recovers after a JWKS timeout once the failure backoff elapses", async () => {
  let fetchCalls = 0;
  let clock = NOW;
  let stalled = true;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    if (stalled) return new Promise(() => {});
    return jwksResponse();
  }, new Map(), () => clock, 20);
  const token = await signedToken({}, {}, { nowMs: clock });

  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
  assert.equal(fetchCalls, 1);

  stalled = false;
  clock += 5_001;
  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 2);
});


test("recovers a failed unknown-kid refresh after backoff without retrying early", async () => {
  let fetchCalls = 0;
  let clock = NOW;
  let keys = [publicJwk];
  let failing = false;
  const verify = authenticator(async () => {
    fetchCalls += 1;
    if (failing) throw new Error("network unavailable");
    return jwksResponse(keys);
  }, new Map(), () => clock);
  assert.deepEqual(
    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
    { subjectId: "user-123" },
  );

  keys = [rotationPublicJwk];
  failing = true;
  clock += 2_000;
  const rotated = await signedToken(
    {}, {}, { pair: rotationPair, kid: ROTATION_KEY_ID, nowMs: clock },
  );
  await assert.rejects(verify(request(rotated)), /OIDC_JWKS_UNAVAILABLE/);
  assert.equal(fetchCalls, 2);

  assert.equal(await verify(request(rotated)), null);
  assert.equal(fetchCalls, 2);

  failing = false;
  clock += 5_001;
  assert.deepEqual(await verify(request(rotated)), { subjectId: "user-123" });
  assert.equal(fetchCalls, 3);
});

