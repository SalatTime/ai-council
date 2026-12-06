const ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = ISSUER + "/.well-known/jwks";
export const AUDIENCE = "ai-council-staging-migrations";
const SUBJECT = "repo:SalatTime@319993432/ai-council@1483886451:environment:staging-migrations";
const WORKFLOW_REF =
  "SalatTime/ai-council/.github/workflows/staging-migrate.yml@refs/heads/main";
const MAX_TOKEN_BYTES = 16 * 1024;
const MAX_JWKS_BYTES = 128 * 1024;
const TIMEOUT_MS = 5000;
const MAX_TOKEN_AGE_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 60;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30_000;
const cache = new Map();
let nextUnknownKidRefreshAt = 0;

export async function readBodyLimited(response, maxBytes) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error("REMOTE_BODY_TOO_LARGE");
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error("REMOTE_BODY_TOO_LARGE");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("REMOTE_BODY_TOO_LARGE");
      }
      chunks.push(item.value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export async function timedFetch(fetchImpl, url, options = {}, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...options,
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    throw new Error("TRUSTED_REMOTE_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
  }
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("INVALID_JWT");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJson(value) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64Url(value)));
}

async function loadJwks(fetchImpl, now, force = false) {
  const current = cache.get(JWKS_URL);
  if (!force && current && current.until > now) return current.keys;
  const response = await timedFetch(
    fetchImpl,
    JWKS_URL,
    { method: "GET", headers: { accept: "application/json" } },
    TIMEOUT_MS,
  );
  if (!response.ok) throw new Error("GITHUB_JWKS_UNAVAILABLE");
  let document;
  try {
    document = JSON.parse(await readBodyLimited(response, MAX_JWKS_BYTES));
  } catch {
    throw new Error("GITHUB_JWKS_INVALID");
  }
  if (!document || !Array.isArray(document.keys) ||
      document.keys.length < 1 || document.keys.length > 32) {
    throw new Error("GITHUB_JWKS_INVALID");
  }
  const keys = document.keys.filter((key) =>
    key && key.kty === "RSA" && typeof key.kid === "string" &&
    key.kid.length > 0 && (key.alg === undefined || key.alg === "RS256") &&
    (key.use === undefined || key.use === "sig") &&
    (key.key_ops === undefined ||
      (Array.isArray(key.key_ops) && key.key_ops.includes("verify"))) &&
    typeof key.n === "string" && typeof key.e === "string"
  );
  if (keys.length === 0) throw new Error("GITHUB_JWKS_INVALID");
  const control = response.headers?.get?.("cache-control") || "";
  const maxAgeMatch = /(?:^|,)\s*max-age=(\d+)/i.exec(control);
  const noCache = /(?:^|,)\s*(?:no-store|no-cache)(?:\s|,|$)/i.test(control);
  const maxAge = noCache ? 0 : maxAgeMatch ? Math.min(Number(maxAgeMatch[1]), 300) : 60;
  cache.set(JWKS_URL, { keys, until: now + maxAge * 1000 });
  return keys;
}

function claimsAreValid(claims, nowSeconds) {
  const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  const sha = /^[a-f0-9]{40}$/i;
  return Boolean(
    claims &&
    claims.iss === ISSUER &&
    claims.aud !== undefined && claims.aud !== null &&
    audiences.length === 1 && audiences[0] === AUDIENCE &&
    claims.sub === SUBJECT &&
    claims.repository === "SalatTime/ai-council" &&
    String(claims.repository_id) === "1483886451" &&
    claims.repository_owner === "SalatTime" &&
    String(claims.repository_owner_id) === "319993432" &&
    claims.event_name === "workflow_dispatch" &&
    claims.ref === "refs/heads/main" &&
    claims.ref_type === "branch" &&
    claims.environment === "staging-migrations" &&
    claims.workflow_ref === WORKFLOW_REF &&
    sha.test(claims.sha || "") &&
    sha.test(claims.workflow_sha || "") &&
    typeof claims.jti === "string" &&
    claims.jti.length >= 16 && claims.jti.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(claims.jti) &&
    /^\d+$/.test(String(claims.run_id || "")) &&
    Number.isSafeInteger(Number(claims.run_attempt)) &&
    Number(claims.run_attempt) === 1 &&
    Number.isFinite(claims.iat) &&
    Number.isFinite(claims.exp) &&
    claims.exp > nowSeconds &&
    claims.iat <= nowSeconds + CLOCK_SKEW_SECONDS &&
    claims.iat >= nowSeconds - MAX_TOKEN_AGE_SECONDS &&
    claims.exp > claims.iat &&
    claims.exp - claims.iat <= MAX_TOKEN_AGE_SECONDS &&
    (claims.nbf === undefined ||
      (Number.isFinite(claims.nbf) && claims.nbf <= nowSeconds + CLOCK_SKEW_SECONDS))
  );
}

export async function verifyGitHubActionsToken(token, {
  fetchImpl = globalThis.fetch,
  now = Date.now(),
} = {}) {
  if (typeof token !== "string" ||
      new TextEncoder().encode(token).byteLength > MAX_TOKEN_BYTES) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) return null;

  let header;
  let claims;
  let signature;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
    signature = decodeBase64Url(parts[2]);
  } catch {
    return null;
  }

  if (!header || header.alg !== "RS256" ||
      typeof header.kid !== "string" || !header.kid ||
      (header.typ !== undefined && String(header.typ).toLowerCase() !== "jwt") ||
      Object.keys(header).some((key) => !["alg", "kid", "typ"].includes(key))) {
    return null;
  }
  if (!Number.isFinite(now) ||
      !claimsAreValid(claims, Math.floor(now / 1000))) return null;

  const cachedBeforeLookup = cache.get(JWKS_URL);
  const hadFreshCache = Boolean(cachedBeforeLookup && cachedBeforeLookup.until > now);
  let keys = await loadJwks(fetchImpl, now);
  let matching = keys.filter((key) => key.kid === header.kid);
  if (matching.length === 0 && hadFreshCache) {
    // Do not let arbitrary, correctly-shaped but unsigned tokens force an
    // unbounded JWKS refresh on every Worker invocation.
    if (now < nextUnknownKidRefreshAt) return null;
    nextUnknownKidRefreshAt = now + UNKNOWN_KID_REFRESH_COOLDOWN_MS;
    keys = await loadJwks(fetchImpl, now, true);
    matching = keys.filter((key) => key.kid === header.kid);
  }
  if (matching.length !== 1) return null;

  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      matching[0],
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    if (key.algorithm.modulusLength < 2048) return null;
    const valid = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      signature,
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    );
    return valid ? claims : null;
  } catch {
    return null;
  }
}
