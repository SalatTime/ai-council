import test from "node:test";
import assert from "node:assert/strict";
import {
  createAuthTokenProvider,
  createMockAuthTokenProvider,
  buildAuthHeaders,
  isValidJwtFormat,
  redactToken,
} from "../src/sse-auth-token.js";

const MOCK_JWT = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEiLCJhdWQiOiJhaS1jb3VuY2lsIiwiaXNzIjoiaHR0cHM6Ly9hdXRoLmV4YW1wbGUuY29tLyIsImV4cCI6OTk5OTk5OTk5OX0.signature";

test("createAuthTokenProvider requires a function resolver", () => {
  assert.throws(() => createAuthTokenProvider(null), /must be a function/);
  assert.throws(() => createAuthTokenProvider("string"), /must be a function/);
  assert.throws(() => createAuthTokenProvider(42), /must be a function/);
});

test("createAuthTokenProvider caches valid tokens", async () => {
  let callCount = 0;
  const provider = createAuthTokenProvider(async () => {
    callCount += 1;
    return MOCK_JWT;
  });

  const token1 = await provider.getToken();
  const token2 = await provider.getToken();
  assert.equal(token1, MOCK_JWT);
  assert.equal(token2, MOCK_JWT);
  assert.equal(callCount, 1, "resolver should only be called once when cached");
});

test("createAuthTokenProvider returns null for empty/invalid tokens", async () => {
  const provider = createAuthTokenProvider(async () => "");
  const token = await provider.getToken();
  assert.equal(token, null);
});

test("createAuthTokenProvider returns null when resolver throws", async () => {
  const provider = createAuthTokenProvider(async () => {
    throw new Error("network error");
  });
  const token = await provider.getToken();
  assert.equal(token, null);
});

test("createAuthTokenProvider clearToken resets cache", async () => {
  let callCount = 0;
  const provider = createAuthTokenProvider(async () => {
    callCount += 1;
    return MOCK_JWT;
  });

  await provider.getToken();
  assert.equal(callCount, 1);
  provider.clearToken();
  await provider.getToken();
  assert.equal(callCount, 2, "resolver should be called again after clearToken");
});

test("createMockAuthTokenProvider returns configured token", async () => {
  const provider = createMockAuthTokenProvider(MOCK_JWT);
  const token = await provider.getToken();
  assert.equal(token, MOCK_JWT);
});

test("createMockAuthTokenProvider returns null when no token", async () => {
  const provider = createMockAuthTokenProvider(null);
  const token = await provider.getToken();
  assert.equal(token, null);
});

test("createMockAuthTokenProvider supports setToken and clearToken", async () => {
  const provider = createMockAuthTokenProvider(null);
  assert.equal(await provider.getToken(), null);
  provider.setToken(MOCK_JWT);
  assert.equal(await provider.getToken(), MOCK_JWT);
  provider.clearToken();
  assert.equal(await provider.getToken(), null);
});

test("buildAuthHeaders includes content-type", () => {
  const headers = buildAuthHeaders(null);
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers.authorization, undefined);
});

test("buildAuthHeaders adds Bearer token when provided", () => {
  const headers = buildAuthHeaders(MOCK_JWT);
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers.authorization, `Bearer ${MOCK_JWT}`);
});

test("buildAuthHeaders ignores empty string token", () => {
  const headers = buildAuthHeaders("");
  assert.equal(headers.authorization, undefined);
});

test("buildAuthHeaders ignores non-string token", () => {
  const headers = buildAuthHeaders(42);
  assert.equal(headers.authorization, undefined);
});

test("isValidJwtFormat accepts valid JWT", () => {
  assert.equal(isValidJwtFormat(MOCK_JWT), true);
});

test("isValidJwtFormat rejects non-string", () => {
  assert.equal(isValidJwtFormat(null), false);
  assert.equal(isValidJwtFormat(42), false);
  assert.equal(isValidJwtFormat(undefined), false);
});

test("isValidJwtFormat rejects malformed tokens", () => {
  assert.equal(isValidJwtFormat("not-a-jwt"), false);
  assert.equal(isValidJwtFormat("a.b"), false);
  assert.equal(isValidJwtFormat("a.b.c.d"), false);
  assert.equal(isValidJwtFormat(""), false);
  assert.equal(isValidJwtFormat(".b.c"), false);
  assert.equal(isValidJwtFormat("a..c"), false);
});

test("redactToken returns no-token for empty/null", () => {
  assert.equal(redactToken(null), "[no token]");
  assert.equal(redactToken(""), "[no token]");
  assert.equal(redactToken(undefined), "[no token]");
});

test("redactToken redacts short tokens fully", () => {
  assert.equal(redactToken("short"), "[redacted]");
  assert.equal(redactToken("123456789012"), "[redacted]");
});

test("redactToken shows first 8 and last 4 chars", () => {
  const token = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.signature";
  const redacted = redactToken(token);
  assert.match(redacted, /^eyJhbGci\.\.\./);
  assert.ok(redacted.includes("..."));
  assert.ok(!redacted.includes(token), "redacted should not contain full token");
});
