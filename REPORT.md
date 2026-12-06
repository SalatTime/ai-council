# OIDC JWKS Refresh Amplification Fix — Report

- Date: 2026-12-05
- Repository: SalatTime/ai-council
- Base branch: `main` @ `5523ebafde288935d57592de3f5d41e9410f6848`
- Work branch: `fix/oidc-jwks-refresh-amplification`
- Code commit: `327cca648b92f368a0a5da2f720335b994ecf578`
- Pull request: https://github.com/SalatTime/ai-council/pull/3 (draft)
- CI: `test` check passed (run `47573607665`)
- Push status: succeeded (`origin/fix/oidc-jwks-refresh-amplification`)
- `main`: not modified
- `feature/staging-migrator-oidc`: inspected read-only; not modified
- Blocker: none

## Summary

The confirmed issue was an unauthenticated JWKS-refresh amplification. A token with a correctly shaped header and claims, but an unknown `kid`, caused a forced JWKS fetch on every request once the cache was warm. Four sequential requests produced four outbound fetches; concurrent cold requests produced one fetch per request.

The fix adds per-JWKS-URL protection in `src/oidc-auth.js`:

1. Per-URL in-flight request coalescing, so concurrent callers share one fetch.
2. A 1-second minimum interval between outbound fetches for the same URL, including providers that send `no-store`/`no-cache`.
3. A 30-second cooldown for forced unknown-`kid` refreshes.
4. A 5-second failure backoff that prevents immediate retry storms and then recovers.

No token claims are cached or trusted. Only IdP key material is cached. Verification still fails closed when keys are unavailable or invalid.

## Confirmed reproduction

Running the new four-request test against the base `src/oidc-auth.js` failed as follows:

| Test | Base result | Expected by new test |
| --- | --- | --- |
| Four unknown-`kid` requests, cold cache | `actual: 4` fetches | 1 fetch |
| Four unknown-`kid` requests, warm cache | `actual: 5` fetches | 2 fetches |
| Eight concurrent unknown-`kid` requests, cold cache | `actual: 8` fetches | 1 fetch |
| Eight concurrent unknown-`kid` refreshes | `actual: 9` fetches | 2 total fetches |

After the fix, all new tests pass.

## Existing staging-auth protections inspected

`worker/staging-migrator-auth.js` on `feature/staging-migrator-oidc` uses a module-level `UNKNOWN_KID_REFRESH_COOLDOWN_MS` and a single `nextUnknownKidRefreshAt` value. That protection was inspected read-only and was not changed. This fix keeps the same intent but scopes state per JWKS URL, adds in-flight coalescing, and adds failure backoff.

## Tests

Focused OIDC suite:

```text
$ node --test tests/oidc-auth.test.js
✔ verifies a signed RS256 access token and caches the trusted JWKS (33.72096ms)
✔ accepts a matching API audience in a multi-audience token (5.292409ms)
✔ rejects unapproved or missing OIDC client identity before fetching JWKS (2.94356ms)
✔ rejects invalid audience and issuer before fetching public keys (1.73052ms)
✔ rejects expired, stale, future-issued and overlong access tokens (3.28826ms)
✔ rejects unsupported algorithms, malformed compact tokens and tampered signatures (2.2256ms)
✔ fails closed when the identity provider JWKS endpoint is unavailable (1.05845ms)
✔ requires HTTPS issuer and trusted JWKS configuration (0.28729ms)
✔ rejects a valid token from a subject outside the explicit owner allow-list (0.8058ms)
✔ refuses to start without an explicit OIDC subject allow-list (0.41005ms)
✔ does not cache JWKS beyond the minimum interval when the provider sends no-store (1.68663ms)
✔ requires the JWKS endpoint to share the issuer origin (0.21022ms)
✔ bounds JWKS fetch duration and aborts a stalled identity-provider request (21.17932ms)
✔ rejects oversized JWKS while streaming and cancels the response body (1.9155ms)
✔ bounds four unknown-kid requests with a cold cache to a single JWKS fetch (1.28847ms)
✔ limits four unknown-kid requests against a warm cache to one refresh (2.69491ms)
✔ coalesces concurrent cold-start JWKS fetches for the same URL (1.4445ms)
✔ coalesces concurrent unknown-kid refreshes for the same URL (2.31483ms)
✔ keeps in-flight coalescing scoped to each JWKS URL (2.06453ms)
✔ refetches after cache expiry and accepts a rotated signing key (2.18167ms)
✔ allows one warm-cache refresh for a legitimate rotated key and throttles more (2.34267ms)
✔ backs off after a JWKS failure and recovers without retrying early (1.99401ms)
✔ recovers after a JWKS timeout once the failure backoff elapses (21.7528ms)
✔ recovers a failed unknown-kid refresh after backoff without retrying early (2.5453ms)
ℹ tests 24
ℹ suites 0
ℹ pass 24
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 230.862777
```

Full project checks:

```text
$ npm run check
exit code 0
```

```text
$ npm test
✔ scheduled reconciliation requires a configured D1 binding (0.59133ms)
✔ scheduled event runs both bounded reconciliation phases against D1 (1.30008ms)
ℹ tests 126
ℹ suites 0
ℹ pass 126
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 416.954565
```

## Files changed

- `src/oidc-auth.js`
- `tests/oidc-auth.test.js`
- `REPORT.md` (this report only)

No migrations, worker deployment files, provider code, secrets, or staging/production configuration were changed.

## Complete code diff

```diff
diff --git a/src/oidc-auth.js b/src/oidc-auth.js
index 77b1905..73058d2 100644
--- a/src/oidc-auth.js
+++ b/src/oidc-auth.js
@@ -5,7 +5,30 @@ const MAX_TOKEN_LIFETIME_SECONDS = 60 * 60;
 const MAX_TOKEN_AGE_SECONDS = 60 * 60;
 const CLOCK_SKEW_SECONDS = 60;
 const MAX_JWKS_CACHE_SECONDS = 5 * 60;
+const JWKS_MIN_FETCH_INTERVAL_MS = 1_000;
+const JWKS_UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30_000;
+const JWKS_FETCH_FAILURE_BACKOFF_MS = 5_000;
 const moduleJwksCache = new Map();
+const moduleJwksState = new WeakMap();
+
+function jwksStateFor(cache, url) {
+  let stateByUrl = moduleJwksState.get(cache);
+  if (!stateByUrl) {
+    stateByUrl = new Map();
+    moduleJwksState.set(cache, stateByUrl);
+  }
+  let state = stateByUrl.get(url);
+  if (!state) {
+    state = {
+      inFlight: null,
+      nextFetchAt: 0,
+      nextUnknownKidRefreshAt: 0,
+      retryAt: 0,
+    };
+    stateByUrl.set(url, state);
+  }
+  return state;
+}
 
 function decodeBase64Url(value) {
   if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
@@ -111,19 +134,7 @@ async function readJwksBodyLimited(response) {
   }
 }
 
-async function loadJwks(
-  url,
-  fetchImpl,
-  cache,
-  now,
-  forceRefresh = false,
-  fetchTimeoutMs = MAX_JWKS_FETCH_TIMEOUT_MS,
-) {
-  const cached = cache.get(url);
-  if (!forceRefresh && cached && cached.expiresAt > now) {
-    return { keys: cached.keys, fromCache: true };
-  }
-
+async function fetchJwksKeys(url, fetchImpl, cache, now, fetchTimeoutMs) {
   const controller = new AbortController();
   let timeoutId;
   const fetchAndRead = async () => {
@@ -212,7 +223,52 @@ async function loadJwks(
     keys,
     expiresAt: now + Math.max(0, maxAge) * 1000,
   });
-  return { keys, fromCache: false };
+  return keys;
+}
+
+async function loadJwks(
+  url,
+  fetchImpl,
+  cache,
+  now,
+  forceRefresh = false,
+  fetchTimeoutMs = MAX_JWKS_FETCH_TIMEOUT_MS,
+) {
+  const state = jwksStateFor(cache, url);
+  const cached = cache.get(url);
+  if (!forceRefresh && cached && cached.expiresAt > now) {
+    return { keys: cached.keys, fromCache: true };
+  }
+
+  if (state.inFlight) {
+    const keys = await state.inFlight;
+    return { keys, fromCache: false };
+  }
+
+  if (state.retryAt > now) {
+    throw new Error("OIDC_JWKS_UNAVAILABLE");
+  }
+
+  // Bound outbound JWKS traffic per URL even when the provider disables HTTP
+  // caching. Within the interval, reuse the last successful key set.
+  if (state.nextFetchAt > now) {
+    if (cached) return { keys: cached.keys, fromCache: true };
+    throw new Error("OIDC_JWKS_UNAVAILABLE");
+  }
+
+  const fetchPromise = fetchJwksKeys(url, fetchImpl, cache, now, fetchTimeoutMs);
+  state.inFlight = fetchPromise;
+  try {
+    const keys = await fetchPromise;
+    state.retryAt = 0;
+    return { keys, fromCache: false };
+  } catch (error) {
+    state.retryAt = now + JWKS_FETCH_FAILURE_BACKOFF_MS;
+    throw error;
+  } finally {
+    state.nextFetchAt = now + JWKS_MIN_FETCH_INTERVAL_MS;
+    if (state.inFlight === fetchPromise) state.inFlight = null;
+  }
 }
 
 function tokenClaimsAreValid(claims, issuer, audience, allowedSubjects, allowedClientIds, nowSeconds) {
@@ -355,8 +411,32 @@ export function createOidcAuthenticator({
     const initial = await loadJwks(jwksUrl, fetchImpl, cache, currentTime, false, fetchTimeoutMs);
     let matchingKeys = initial.keys.filter((key) => key.kid === header.kid);
     if (matchingKeys.length === 0 && initial.fromCache) {
-      const refreshed = await loadJwks(jwksUrl, fetchImpl, cache, currentTime, true, fetchTimeoutMs);
-      matchingKeys = refreshed.keys.filter((key) => key.kid === header.kid);
+      const state = jwksStateFor(cache, jwksUrl);
+      if (state.inFlight) {
+        // Join the single refresh already permitted for this URL.
+        const keys = await state.inFlight;
+        matchingKeys = keys.filter((key) => key.kid === header.kid);
+      } else if (
+        currentTime < state.nextUnknownKidRefreshAt ||
+        currentTime < state.nextFetchAt
+      ) {
+        // An unknown key ID may be a rotation, but unauthenticated requests
+        // must not force one outbound JWKS fetch each.
+        return null;
+      } else {
+        state.nextUnknownKidRefreshAt =
+          currentTime + JWKS_UNKNOWN_KID_REFRESH_COOLDOWN_MS;
+        try {
+          const refreshed = await loadJwks(
+            jwksUrl, fetchImpl, cache, currentTime, true, fetchTimeoutMs,
+          );
+          matchingKeys = refreshed.keys.filter((key) => key.kid === header.kid);
+        } catch (error) {
+          state.nextUnknownKidRefreshAt =
+            currentTime + JWKS_FETCH_FAILURE_BACKOFF_MS;
+          throw error;
+        }
+      }
     }
     if (matchingKeys.length !== 1) return null;
     const jwk = matchingKeys[0];
diff --git a/tests/oidc-auth.test.js b/tests/oidc-auth.test.js
index 18ad89a..7472951 100644
--- a/tests/oidc-auth.test.js
+++ b/tests/oidc-auth.test.js
@@ -7,6 +7,7 @@ const AUDIENCE = "ai-council-api";
 const JWKS_URL = "https://identity.example.test/.well-known/jwks.json";
 const NOW = Date.parse("2026-12-04T21:30:00.000Z");
 const KEY_ID = "council-test-key";
+const ROTATION_KEY_ID = "council-rotation-key";
 
 const pair = await crypto.subtle.generateKey(
   { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
@@ -21,6 +22,19 @@ const publicJwk = {
   key_ops: ["verify"],
 };
 
+const rotationPair = await crypto.subtle.generateKey(
+  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
+  true,
+  ["sign", "verify"],
+);
+const rotationPublicJwk = {
+  ...await crypto.subtle.exportKey("jwk", rotationPair.publicKey),
+  kid: ROTATION_KEY_ID,
+  alg: "RS256",
+  use: "sig",
+  key_ops: ["verify"],
+};
+
 function base64url(value) {
   const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
   let binary = "";
@@ -28,15 +42,18 @@ function base64url(value) {
   return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
 }
 
-async function signedToken(claimOverrides = {}, headerOverrides = {}) {
-  const header = { alg: "RS256", typ: "JWT", kid: KEY_ID, ...headerOverrides };
+async function signedToken(claimOverrides = {}, headerOverrides = {}, options = {}) {
+  const signingPair = options.pair || pair;
+  const kid = options.kid || KEY_ID;
+  const nowMs = options.nowMs ?? NOW;
+  const header = { alg: "RS256", typ: "JWT", kid, ...headerOverrides };
   const claims = {
     iss: ISSUER,
     sub: "user-123",
     aud: AUDIENCE,
     azp: "native-mobile-client-id",
-    iat: Math.floor(NOW / 1000) - 30,
-    exp: Math.floor(NOW / 1000) + 300,
+    iat: Math.floor(nowMs / 1000) - 30,
+    exp: Math.floor(nowMs / 1000) + 300,
     ...claimOverrides,
   };
   const encodedHeader = base64url(JSON.stringify(header));
@@ -44,7 +61,7 @@ async function signedToken(claimOverrides = {}, headerOverrides = {}) {
   const signingInput = encodedHeader + "." + encodedClaims;
   const signature = new Uint8Array(await crypto.subtle.sign(
     { name: "RSASSA-PKCS1-v1_5" },
-    pair.privateKey,
+    signingPair.privateKey,
     new TextEncoder().encode(signingInput),
   ));
   return signingInput + "." + base64url(signature);
@@ -57,7 +74,7 @@ function request(token) {
   });
 }
 
-function authenticator(fetchImpl, cache = new Map()) {
+function authenticator(fetchImpl, cache = new Map(), now = () => NOW, fetchTimeoutMs) {
   return createOidcAuthenticator({
     issuer: ISSUER,
     audience: AUDIENCE,
@@ -65,11 +82,20 @@ function authenticator(fetchImpl, cache = new Map()) {
     allowedSubjects: ["user-123"],
     allowedClientIds: ["native-mobile-client-id"],
     fetchImpl,
-    now: () => NOW,
+    now,
     cache,
+    fetchTimeoutMs,
   });
 }
 
+function deferred() {
+  let resolve;
+  const promise = new Promise((resolvePromise) => {
+    resolve = resolvePromise;
+  });
+  return { promise, resolve };
+}
+
 function jwksResponse(keys = [publicJwk]) {
   return new Response(JSON.stringify({ keys }), {
     status: 200,
@@ -218,17 +244,19 @@ test("refuses to start without an explicit OIDC subject allow-list", () => {
 });
 
 
-test("does not cache JWKS when the provider sends no-store or no-cache", async () => {
+test("does not cache JWKS beyond the minimum interval when the provider sends no-store", async () => {
   let fetchCalls = 0;
+  let clock = NOW;
   const verify = authenticator(async () => {
     fetchCalls += 1;
     return new Response(JSON.stringify({ keys: [publicJwk] }), {
       status: 200,
       headers: { "cache-control": "no-store" },
     });
-  });
-  const token = await signedToken();
+  }, new Map(), () => clock);
+  const token = await signedToken({}, {}, { nowMs: clock });
   assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
+  clock += 1_001;
   assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
   assert.equal(fetchCalls, 2);
 });
@@ -288,3 +316,242 @@ test("rejects oversized JWKS while streaming and cancels the response body", asy
   );
   assert.equal(cancelled, true);
 });
+
+test("bounds four unknown-kid requests with a cold cache to a single JWKS fetch", async () => {
+  let fetchCalls = 0;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    return jwksResponse();
+  });
+  const token = await signedToken({}, { kid: "unknown-key" });
+  const results = [];
+  for (let index = 0; index < 4; index += 1) {
+    results.push(await verify(request(token)));
+  }
+  assert.deepEqual(results, [null, null, null, null]);
+  assert.equal(fetchCalls, 1);
+});
+
+test("limits four unknown-kid requests against a warm cache to one refresh", async () => {
+  let fetchCalls = 0;
+  let clock = NOW;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    return jwksResponse();
+  }, new Map(), () => clock);
+  assert.deepEqual(
+    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
+    { subjectId: "user-123" },
+  );
+  const token = await signedToken({}, { kid: "unknown-key" }, { nowMs: clock + 2_000 });
+  const results = [];
+  for (let index = 0; index < 4; index += 1) {
+    clock += 1_000;
+    results.push(await verify(request(token)));
+  }
+  assert.deepEqual(results, [null, null, null, null]);
+  assert.equal(fetchCalls, 2);
+});
+
+test("coalesces concurrent cold-start JWKS fetches for the same URL", async () => {
+  const gate = deferred();
+  let fetchCalls = 0;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    await gate.promise;
+    return jwksResponse();
+  });
+  const token = await signedToken({}, { kid: "unknown-key" });
+  const pending = Array.from({ length: 8 }, () => verify(request(token)));
+  await new Promise((resolve) => setImmediate(resolve));
+  gate.resolve();
+  assert.deepEqual(await Promise.all(pending), Array(8).fill(null));
+  assert.equal(fetchCalls, 1);
+});
+
+test("coalesces concurrent unknown-kid refreshes for the same URL", async () => {
+  const gate = deferred();
+  let fetchCalls = 0;
+  let clock = NOW;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    if (fetchCalls === 1) return jwksResponse();
+    await gate.promise;
+    return jwksResponse();
+  }, new Map(), () => clock);
+  assert.deepEqual(
+    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
+    { subjectId: "user-123" },
+  );
+  clock += 2_000;
+  const token = await signedToken({}, { kid: "unknown-key" }, { nowMs: clock });
+  const pending = Array.from({ length: 8 }, () => verify(request(token)));
+  await new Promise((resolve) => setImmediate(resolve));
+  gate.resolve();
+  assert.deepEqual(await Promise.all(pending), Array(8).fill(null));
+  assert.equal(fetchCalls, 2);
+});
+
+test("keeps in-flight coalescing scoped to each JWKS URL", async () => {
+  const cache = new Map();
+  const otherIssuer = "https://other-identity.example.test/";
+  const otherJwksUrl = otherIssuer + ".well-known/jwks.json";
+  const gateA = deferred();
+  const gateB = deferred();
+  let fetchesA = 0;
+  let fetchesB = 0;
+  const verifyA = authenticator(async () => {
+    fetchesA += 1;
+    await gateA.promise;
+    return jwksResponse();
+  }, cache);
+  const verifyB = createOidcAuthenticator({
+    issuer: otherIssuer,
+    audience: AUDIENCE,
+    jwksUrl: otherJwksUrl,
+    allowedSubjects: ["user-123"],
+    allowedClientIds: ["native-mobile-client-id"],
+    fetchImpl: async () => {
+      fetchesB += 1;
+      await gateB.promise;
+      return jwksResponse();
+    },
+    now: () => NOW,
+    cache,
+  });
+  const pendingA = verifyA(request(await signedToken()));
+  const pendingB = verifyB(request(await signedToken({ iss: otherIssuer })));
+  await new Promise((resolve) => setImmediate(resolve));
+  gateA.resolve();
+  gateB.resolve();
+  assert.deepEqual(await pendingA, { subjectId: "user-123" });
+  assert.deepEqual(await pendingB, { subjectId: "user-123" });
+  assert.equal(fetchesA, 1);
+  assert.equal(fetchesB, 1);
+});
+
+test("refetches after cache expiry and accepts a rotated signing key", async () => {
+  let fetchCalls = 0;
+  let keys = [publicJwk];
+  let clock = NOW;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    return jwksResponse(keys);
+  }, new Map(), () => clock);
+  assert.deepEqual(
+    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
+    { subjectId: "user-123" },
+  );
+
+  keys = [rotationPublicJwk];
+  clock += 301_000;
+  const rotated = await signedToken(
+    {}, {}, { pair: rotationPair, kid: ROTATION_KEY_ID, nowMs: clock },
+  );
+  assert.deepEqual(await verify(request(rotated)), { subjectId: "user-123" });
+  assert.equal(fetchCalls, 2);
+});
+
+test("allows one warm-cache refresh for a legitimate rotated key and throttles more", async () => {
+  let fetchCalls = 0;
+  let keys = [publicJwk];
+  let clock = NOW;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    return jwksResponse(keys);
+  }, new Map(), () => clock);
+  assert.deepEqual(
+    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
+    { subjectId: "user-123" },
+  );
+
+  keys = [rotationPublicJwk];
+  clock += 2_000;
+  const rotated = await signedToken(
+    {}, {}, { pair: rotationPair, kid: ROTATION_KEY_ID, nowMs: clock },
+  );
+  assert.deepEqual(await verify(request(rotated)), { subjectId: "user-123" });
+  assert.equal(fetchCalls, 2);
+
+  clock += 1_000;
+  const unknown = await signedToken({}, { kid: "unknown-key" }, { nowMs: clock });
+  assert.equal(await verify(request(unknown)), null);
+  assert.equal(fetchCalls, 2);
+});
+
+test("backs off after a JWKS failure and recovers without retrying early", async () => {
+  let fetchCalls = 0;
+  let clock = NOW;
+  let failing = true;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    if (failing) throw new Error("network unavailable");
+    return jwksResponse();
+  }, new Map(), () => clock);
+  const token = await signedToken({}, {}, { nowMs: clock });
+
+  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
+  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
+  assert.equal(fetchCalls, 1);
+
+  failing = false;
+  clock += 5_001;
+  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
+  assert.equal(fetchCalls, 2);
+});
+
+test("recovers after a JWKS timeout once the failure backoff elapses", async () => {
+  let fetchCalls = 0;
+  let clock = NOW;
+  let stalled = true;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    if (stalled) return new Promise(() => {});
+    return jwksResponse();
+  }, new Map(), () => clock, 20);
+  const token = await signedToken({}, {}, { nowMs: clock });
+
+  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
+  await assert.rejects(verify(request(token)), /OIDC_JWKS_UNAVAILABLE/);
+  assert.equal(fetchCalls, 1);
+
+  stalled = false;
+  clock += 5_001;
+  assert.deepEqual(await verify(request(token)), { subjectId: "user-123" });
+  assert.equal(fetchCalls, 2);
+});
+
+
+test("recovers a failed unknown-kid refresh after backoff without retrying early", async () => {
+  let fetchCalls = 0;
+  let clock = NOW;
+  let keys = [publicJwk];
+  let failing = false;
+  const verify = authenticator(async () => {
+    fetchCalls += 1;
+    if (failing) throw new Error("network unavailable");
+    return jwksResponse(keys);
+  }, new Map(), () => clock);
+  assert.deepEqual(
+    await verify(request(await signedToken({}, {}, { nowMs: clock }))),
+    { subjectId: "user-123" },
+  );
+
+  keys = [rotationPublicJwk];
+  failing = true;
+  clock += 2_000;
+  const rotated = await signedToken(
+    {}, {}, { pair: rotationPair, kid: ROTATION_KEY_ID, nowMs: clock },
+  );
+  await assert.rejects(verify(request(rotated)), /OIDC_JWKS_UNAVAILABLE/);
+  assert.equal(fetchCalls, 2);
+
+  assert.equal(await verify(request(rotated)), null);
+  assert.equal(fetchCalls, 2);
+
+  failing = false;
+  clock += 5_001;
+  assert.deepEqual(await verify(request(rotated)), { subjectId: "user-123" });
+  assert.equal(fetchCalls, 3);
+});
+
```
