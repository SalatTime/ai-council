import test from "node:test";
import assert from "node:assert/strict";
import { createNeonAuthClient, isJwt, isNeonAuthConfigured, NeonAuthError, NeonConfigurationError } from "../js/neon-auth.js";

function fakeFetch(sequence = []) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const next = sequence.shift() || { status: 200, body: {} };
    return new Response(JSON.stringify(next.body), {
      status: next.status || 200,
      headers: { "content-type": "application/json", ...(next.headers || {}) },
    });
  };
  return { calls, fetchImpl };
}

function jwt(payload) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(payload)}.signature`;
}

const AUTH_URL = "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth";

test("auth configuration requires a public https URL", () => {
  assert.equal(isNeonAuthConfigured(AUTH_URL), true);
  assert.equal(isNeonAuthConfigured("http://localhost:3000"), false);
  assert.equal(isNeonAuthConfigured(""), false);
  assert.throws(() => createNeonAuthClient({ authUrl: "" }), (error) => error instanceof NeonConfigurationError);
});

test("sign-up posts to the Better Auth email endpoint and never sends a database secret", async () => {
  const { calls, fetchImpl } = fakeFetch([
    { body: { user: { id: "user_1", email: "buyer@example.com", name: "Buyer", emailVerified: false } } },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  const result = await auth.signUp({ email: "buyer@example.com", password: "a-long-password", name: "Buyer" });
  assert.equal(result.ok, true);
  assert.equal(result.requiresVerification, true);
  assert.equal(calls[0].url, `${AUTH_URL}/sign-up/email`);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[0].init.headers["X-Appwrite-Key"], undefined);
  assert.equal(JSON.parse(calls[0].init.body).email, "buyer@example.com");
});

test("sign-in keeps the JWT in memory and getAccessToken reuses it", async () => {
  const token = jwt({ sub: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch([
    { body: { session: { id: "session_1" }, user: { id: "user_1", email: "buyer@example.com", emailVerified: true } }, headers: { "set-auth-jwt": token } },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  const result = await auth.signIn({ email: "buyer@example.com", password: "secret" });
  assert.equal(result.ok, true);
  assert.equal(result.user.id, "user_1");
  assert.equal(await auth.getAccessToken(), token);
  assert.equal(calls.length, 1, "a cached token must not trigger another session request");
});

test("get-session restores a session after a page reload", async () => {
  const token = jwt({ sub: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch([
    { body: { session: { id: "session_1" }, user: { id: "user_1", email: "buyer@example.com", name: "Buyer", emailVerified: true } }, headers: { "set-auth-jwt": token } },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  const session = await auth.getSession();
  assert.equal(session.user.id, "user_1");
  assert.equal(session.user.emailVerified, true);
  assert.equal(calls[0].url, `${AUTH_URL}/get-session`);
  assert.equal(calls[0].init.method, "GET");
});

test("unverified sign-in is reported as EMAIL_NOT_VERIFIED", async () => {
  const { fetchImpl } = fakeFetch([{ status: 403, body: { message: "Email not verified" } }]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await assert.rejects(
    () => auth.signIn({ email: "buyer@example.com", password: "secret" }),
    (error) => error instanceof NeonAuthError && error.code === "EMAIL_NOT_VERIFIED" && error.status === 403,
  );
});

test("email OTP verification, resend and password reset use the managed endpoints", async () => {
  const token = jwt({ sub: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch([
    { body: { user: { id: "user_1", emailVerified: true } } },
    { body: { session: { id: "session_1" }, user: { id: "user_1", emailVerified: true } }, headers: { "set-auth-jwt": token } },
    { body: {} },
    { body: {} },
    { body: {} },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await auth.verifyEmailOtp({ email: "buyer@example.com", otp: "123456" });
  await auth.getSession();
  await auth.sendVerificationOtp({ email: "buyer@example.com" });
  await auth.requestPasswordResetOtp({ email: "buyer@example.com" });
  await auth.resetPasswordOtp({ email: "buyer@example.com", otp: "654321", password: "new-long-password" });
  const paths = calls.map((call) => new URL(call.url).pathname);
  assert.ok(paths.some((path) => path.endsWith("/email-otp/verify-email")));
  assert.ok(paths.some((path) => path.endsWith("/get-session")));
  assert.ok(paths.some((path) => path.endsWith("/email-otp/send-verification-otp")));
  assert.ok(paths.some((path) => path.endsWith("/forget-password/email-otp")));
  assert.ok(paths.some((path) => path.endsWith("/email-otp/reset-password")));
});

test("anonymous access JWT is fetched, cached and refreshed before expiry", async () => {
  let clock = 1_000_000;
  const token1 = jwt({ role: "anon", exp: Math.floor((clock + 60_000) / 1000) });
  const token2 = jwt({ role: "anon", exp: Math.floor((clock + 180_000) / 1000) });
  const { calls, fetchImpl } = fakeFetch([
    { body: { token: token1, expires_at: Math.floor((clock + 60_000) / 1000) } },
    { body: { token: token2, expires_at: Math.floor((clock + 180_000) / 1000) } },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl, now: () => clock });

  assert.equal(await auth.getAnonymousToken(), token1);
  assert.equal(await auth.getAnonymousToken(), token1);
  assert.equal(calls.length, 1, "a live anonymous token is cached");
  assert.equal(calls[0].url, `${AUTH_URL}/token/anonymous`);

  clock += 31_000;
  assert.equal(await auth.getAnonymousToken(), token2);
  assert.equal(calls.length, 2, "the token is refreshed before its expiry");
});

test("sign-out clears the in-memory token", async () => {
  const token = jwt({ sub: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 });
  const { fetchImpl } = fakeFetch([
    { body: { session: { access_token: token }, user: { id: "user_1" } } },
    { body: {} },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  await auth.getSession();
  assert.equal(await auth.getAccessToken(), token);
  await auth.signOut();
  assert.equal(await auth.getAccessToken(), null);
});


test("anonymous token requests do not send cookies or capture a user token", async () => {
  const token = jwt({ role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch([
    { body: { token, expires_at: Math.floor(Date.now() / 1000) + 3600 }, headers: { "set-auth-jwt": jwt({ sub: "user_1" }) } },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  assert.equal(await auth.getAnonymousToken(), token);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(await auth.getAccessToken(), null, "anonymous response must not become a user access token");
});

test("opaque or malformed session tokens are not used as Data API bearer tokens", async () => {
  const { fetchImpl } = fakeFetch([
    { body: { session: { access_token: "opaque-token" }, user: { id: "user_1" } } },
  ]);
  const auth = createNeonAuthClient({ authUrl: AUTH_URL, fetchImpl });
  const session = await auth.getSession();
  assert.equal(session.accessToken, null);
  assert.equal(isJwt("opaque-token"), false);
  assert.equal(isJwt(jwt({ sub: "user_1" })), true);
});
