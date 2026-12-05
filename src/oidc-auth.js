const MAX_TOKEN_BYTES = 16 * 1024;
const MAX_JWKS_BYTES = 128 * 1024;
const MAX_JWKS_FETCH_TIMEOUT_MS = 5_000;
const MAX_TOKEN_LIFETIME_SECONDS = 60 * 60;
const MAX_TOKEN_AGE_SECONDS = 60 * 60;
const CLOCK_SKEW_SECONDS = 60;
const MAX_JWKS_CACHE_SECONDS = 5 * 60;
const JWKS_MIN_FETCH_INTERVAL_MS = 1_000;
const JWKS_UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30_000;
const JWKS_FETCH_FAILURE_BACKOFF_MS = 5_000;
const moduleJwksCache = new Map();
const moduleJwksState = new WeakMap();

function jwksStateFor(cache, url) {
  let stateByUrl = moduleJwksState.get(cache);
  if (!stateByUrl) {
    stateByUrl = new Map();
    moduleJwksState.set(cache, stateByUrl);
  }
  let state = stateByUrl.get(url);
  if (!state) {
    state = {
      inFlight: null,
      nextFetchAt: 0,
      nextUnknownKidRefreshAt: 0,
      retryAt: 0,
    };
    stateByUrl.set(url, state);
  }
  return state;
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("Invalid base64url value.");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeJsonSegment(value) {
  const bytes = decodeBase64Url(value);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function validJwksConfiguration(issuer, audience, jwksUrl) {
  if (
    typeof issuer !== "string" ||
    typeof audience !== "string" ||
    issuer.length === 0 ||
    audience.length === 0
  ) {
    throw new TypeError("OIDC_ISSUER and OIDC_AUDIENCE are required.");
  }

  let issuerUrl;
  let keysUrl;
  try {
    issuerUrl = new URL(issuer);
    keysUrl = new URL(jwksUrl);
  } catch {
    throw new TypeError("Invalid OIDC issuer or JWKS URL.");
  }

  if (
    issuerUrl.protocol !== "https:" ||
    issuerUrl.username ||
    issuerUrl.password ||
    issuerUrl.search ||
    issuerUrl.hash ||
    !["", "/"].includes(issuerUrl.pathname) ||
    keysUrl.protocol !== "https:" ||
    keysUrl.username ||
    keysUrl.password ||
    keysUrl.hash ||
    keysUrl.search ||
    keysUrl.origin !== issuerUrl.origin
  ) {
    throw new TypeError("OIDC issuer and JWKS URL must use trusted HTTPS URLs.");
  }
}

async function readJwksBodyLimited(response) {
  if (!response.body || typeof response.body.getReader !== "function") return "";

  const reader = response.body.getReader();
  const chunks = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("OIDC_JWKS_INVALID");
      }
      byteLength += value.byteLength;
      if (byteLength > MAX_JWKS_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // The response is already rejected; cancellation is best effort.
        }
        throw new Error("OIDC_JWKS_INVALID");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error?.message === "OIDC_JWKS_INVALID") throw error;
    throw new Error("OIDC_JWKS_INVALID");
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // A failed stream may already have released its reader.
    }
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("OIDC_JWKS_INVALID");
  }
}

async function fetchJwksKeys(url, fetchImpl, cache, now, fetchTimeoutMs) {
  const controller = new AbortController();
  let timeoutId;
  const fetchAndRead = async () => {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      throw new Error("OIDC_JWKS_UNAVAILABLE");
    }

    if (!response || response.ok !== true) {
      throw new Error("OIDC_JWKS_UNAVAILABLE");
    }

    let raw;
    try {
      raw = await readJwksBodyLimited(response);
    } catch {
      throw new Error("OIDC_JWKS_INVALID");
    }
    return { response, raw };
  };

  let fetched;
  try {
    fetched = await Promise.race([
      fetchAndRead(),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          controller.abort();
          reject(new Error("OIDC_JWKS_UNAVAILABLE"));
        }, fetchTimeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeoutId);
  }

  const { response, raw } = fetched;
  let document;
  try {
    document = JSON.parse(raw);
  } catch {
    throw new Error("OIDC_JWKS_INVALID");
  }

  if (
    !document ||
    !Array.isArray(document.keys) ||
    document.keys.length === 0 ||
    document.keys.length > 32
  ) {
    throw new Error("OIDC_JWKS_INVALID");
  }

  const keys = document.keys.filter((key) =>
    key &&
    key.kty === "RSA" &&
    typeof key.kid === "string" &&
    key.kid.length > 0 &&
    (key.alg === undefined || key.alg === "RS256") &&
    (key.use === undefined || key.use === "sig") &&
    (key.key_ops === undefined ||
      (Array.isArray(key.key_ops) && key.key_ops.includes("verify"))) &&
    typeof key.n === "string" &&
    typeof key.e === "string"
  );

  if (keys.length === 0) throw new Error("OIDC_JWKS_INVALID");

  const cacheControl = response.headers?.get?.("cache-control") || "";
  const maxAgeMatch = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl);
  const forbidsCaching = /(?:^|,)\s*(?:no-store|no-cache)(?:\s|,|$)/i.test(cacheControl);
  const maxAge = forbidsCaching
    ? 0
    : maxAgeMatch
      ? Math.min(Number(maxAgeMatch[1]), MAX_JWKS_CACHE_SECONDS)
      : 60;

  cache.set(url, {
    keys,
    expiresAt: now + Math.max(0, maxAge) * 1000,
  });
  return keys;
}

async function loadJwks(
  url,
  fetchImpl,
  cache,
  now,
  forceRefresh = false,
  fetchTimeoutMs = MAX_JWKS_FETCH_TIMEOUT_MS,
) {
  const state = jwksStateFor(cache, url);
  const cached = cache.get(url);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return { keys: cached.keys, fromCache: true };
  }

  if (state.inFlight) {
    const keys = await state.inFlight;
    return { keys, fromCache: false };
  }

  if (state.retryAt > now) {
    throw new Error("OIDC_JWKS_UNAVAILABLE");
  }

  // Bound outbound JWKS traffic per URL even when the provider disables HTTP
  // caching. Within the interval, reuse the last successful key set.
  if (state.nextFetchAt > now) {
    if (cached) return { keys: cached.keys, fromCache: true };
    throw new Error("OIDC_JWKS_UNAVAILABLE");
  }

  const fetchPromise = fetchJwksKeys(url, fetchImpl, cache, now, fetchTimeoutMs);
  state.inFlight = fetchPromise;
  try {
    const keys = await fetchPromise;
    state.retryAt = 0;
    return { keys, fromCache: false };
  } catch (error) {
    state.retryAt = now + JWKS_FETCH_FAILURE_BACKOFF_MS;
    throw error;
  } finally {
    state.nextFetchAt = now + JWKS_MIN_FETCH_INTERVAL_MS;
    if (state.inFlight === fetchPromise) state.inFlight = null;
  }
}

function tokenClaimsAreValid(claims, issuer, audience, allowedSubjects, allowedClientIds, nowSeconds) {
  if (
    !claims ||
    typeof claims !== "object" ||
    Array.isArray(claims) ||
    claims.iss !== issuer ||
    typeof claims.sub !== "string" ||
    claims.sub.length === 0 ||
    claims.sub.length > 255 ||
    !allowedSubjects.has(claims.sub) ||
    !Number.isFinite(claims.exp) ||
    !Number.isFinite(claims.iat)
  ) {
    return false;
  }

  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  // An access token can legitimately target multiple audiences (for example,
  // an API and the OIDC user-info endpoint). The API must be one of them.
  if (!audiences.includes(audience)) return false;

  // Bind tokens to the intended native client as well as the API audience.
  // Auth0's default access-token profile uses azp; RFC 9068 uses client_id.
  const clientClaims = [claims.azp, claims.client_id].filter((value) => value !== undefined);
  if (
    clientClaims.length === 0 ||
    clientClaims.some((value) =>
      typeof value !== "string" || value.length === 0 || !allowedClientIds.has(value)
    )
  ) return false;

  if (
    claims.exp <= nowSeconds ||
    claims.iat > nowSeconds + CLOCK_SKEW_SECONDS ||
    claims.iat < nowSeconds - MAX_TOKEN_AGE_SECONDS ||
    claims.exp <= claims.iat ||
    claims.exp - claims.iat > MAX_TOKEN_LIFETIME_SECONDS
  ) {
    return false;
  }

  if (
    claims.nbf !== undefined &&
    (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS)
  ) {
    return false;
  }

  return true;
}

/**
 * Verifies short-lived RS256 OIDC access tokens for the Council API.
 * Issuer, API audience and JWKS URL are trusted server configuration only;
 * no token header may choose a key URL, algorithm, issuer or audience.
 */
export function createOidcAuthenticator({
  issuer,
  audience,
  jwksUrl,
  allowedSubjects = [],
  allowedClientIds = [],
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  cache = moduleJwksCache,
  fetchTimeoutMs = MAX_JWKS_FETCH_TIMEOUT_MS,
} = {}) {
  validJwksConfiguration(issuer, audience, jwksUrl);
  if (
    !Array.isArray(allowedSubjects) ||
    allowedSubjects.length === 0 ||
    allowedSubjects.length > 100 ||
    allowedSubjects.some((subject) => typeof subject !== "string" || subject.length === 0 || subject.length > 255)
  ) {
    throw new TypeError("At least one exact OIDC subject allow-list entry is required.");
  }
  const subjectAllowList = new Set(allowedSubjects);
  if (
    !Array.isArray(allowedClientIds) ||
    allowedClientIds.length === 0 ||
    allowedClientIds.length > 20 ||
    allowedClientIds.some((clientId) =>
      typeof clientId !== "string" || clientId.length === 0 || clientId.length > 255
    )
  ) {
    throw new TypeError("At least one exact OIDC client ID allow-list entry is required.");
  }
  const clientIdAllowList = new Set(allowedClientIds);
  if (
    typeof fetchImpl !== "function" ||
    typeof now !== "function" ||
    !cache ||
    !Number.isSafeInteger(fetchTimeoutMs) ||
    fetchTimeoutMs < 1 ||
    fetchTimeoutMs > 10_000
  ) {
    throw new TypeError("Invalid OIDC authenticator dependencies.");
  }

  return async function authenticate(request) {
    const authorization = request?.headers?.get("authorization") || "";
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization);
    if (!match || match[1].length > MAX_TOKEN_BYTES) return null;

    const parts = match[1].split(".");
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;

    let header;
    let claims;
    let signature;
    try {
      header = decodeJsonSegment(parts[0]);
      claims = decodeJsonSegment(parts[1]);
      signature = decodeBase64Url(parts[2]);
    } catch {
      return null;
    }

    if (
      !header ||
      typeof header !== "object" ||
      header.alg !== "RS256" ||
      typeof header.kid !== "string" ||
      header.kid.length === 0 ||
      (header.typ !== undefined &&
        (typeof header.typ !== "string" ||
          !["jwt", "at+jwt"].includes(header.typ.toLowerCase()))) ||
      Object.keys(header).some((key) => !["alg", "typ", "kid"].includes(key))
    ) {
      return null;
    }

    const currentTime = now();
    if (!Number.isFinite(currentTime)) throw new Error("OIDC_CLOCK_UNAVAILABLE");
    const nowSeconds = Math.floor(currentTime / 1000);
    if (!tokenClaimsAreValid(claims, issuer, audience, subjectAllowList, clientIdAllowList, nowSeconds)) return null;

    const initial = await loadJwks(jwksUrl, fetchImpl, cache, currentTime, false, fetchTimeoutMs);
    let matchingKeys = initial.keys.filter((key) => key.kid === header.kid);
    if (matchingKeys.length === 0 && initial.fromCache) {
      const state = jwksStateFor(cache, jwksUrl);
      if (state.inFlight) {
        // Join the single refresh already permitted for this URL.
        const keys = await state.inFlight;
        matchingKeys = keys.filter((key) => key.kid === header.kid);
      } else if (
        currentTime < state.nextUnknownKidRefreshAt ||
        currentTime < state.nextFetchAt
      ) {
        // An unknown key ID may be a rotation, but unauthenticated requests
        // must not force one outbound JWKS fetch each.
        return null;
      } else {
        state.nextUnknownKidRefreshAt =
          currentTime + JWKS_UNKNOWN_KID_REFRESH_COOLDOWN_MS;
        try {
          const refreshed = await loadJwks(
            jwksUrl, fetchImpl, cache, currentTime, true, fetchTimeoutMs,
          );
          matchingKeys = refreshed.keys.filter((key) => key.kid === header.kid);
        } catch (error) {
          state.nextUnknownKidRefreshAt =
            currentTime + JWKS_FETCH_FAILURE_BACKOFF_MS;
          throw error;
        }
      }
    }
    if (matchingKeys.length !== 1) return null;
    const jwk = matchingKeys[0];

    try {
      const publicKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      if (publicKey.algorithm.modulusLength < 2048) return null;

      const signingInput = new TextEncoder().encode(parts[0] + "." + parts[1]);
      const verified = await crypto.subtle.verify(
        { name: "RSASSA-PKCS1-v1_5" },
        publicKey,
        signature,
        signingInput,
      );
      return verified ? { subjectId: claims.sub } : null;
    } catch {
      return null;
    }
  };
}
