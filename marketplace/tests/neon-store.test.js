import test from "node:test";
import assert from "node:assert/strict";
import { describeEnvironment } from "../js/config.js";
import { createNeonStore, mapNeonError } from "../js/neon-store.js";
import { NeonAuthError } from "../js/neon-auth.js";
import { NeonDataError } from "../js/neon-data.js";
import { validSubmission } from "./helpers.js";

const config = {
  mode: "neon",
  neon: {
    authUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    dataApiUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
  },
  flags: { PAYMENT_ENABLED: false },
};

function fakeAuth(overrides = {}) {
  return {
    async getSession() {
      return {
        user: { id: "user_1", email: "buyer@example.com", name: "Buyer One", emailVerified: true },
        accessToken: "jwt",
      };
    },
    async signUp() {
      return { ok: true, user: { id: "user_1", email: "buyer@example.com", name: "Buyer One", emailVerified: true }, requiresVerification: false };
    },
    async signIn() {
      return { ok: true, user: { id: "user_1", email: "buyer@example.com", name: "Buyer One", emailVerified: true } };
    },
    async signOut() {
      return { ok: true };
    },
    async verifyEmailOtp() {
      return { ok: true };
    },
    async sendVerificationOtp() {
      return { ok: true };
    },
    async requestPasswordResetOtp() {
      return { ok: true, message: "If an account exists, a code will be sent." };
    },
    async resetPasswordOtp() {
      return { ok: true };
    },
    ...overrides,
  };
}

function fakeData(handler = async () => ({})) {
  const calls = [];
  return {
    calls,
    async rpc(name, args, options) {
      calls.push({ name, args, options });
      return handler(name, args, options);
    },
  };
}

test("a guest session never reaches the Data API and is not database contact", async () => {
  const data = fakeData();
  const store = createNeonStore({ config, auth: fakeAuth({ async getSession() { return null; } }), data });

  assert.equal(await store.getSession(), null, "a guest has no session");
  assert.deepEqual(data.calls, [], "no Data API request is made for a guest");
  assert.equal(store.hasDatabaseContact(), false, "Auth answering does not prove the database is reachable");
});

test("an Auth 401 is a normal guest, while a network failure is a real outage", async () => {
  const data = fakeData();
  const guest = createNeonStore({
    config,
    auth: fakeAuth({ async getSession() { throw new NeonAuthError("Unauthorized", { status: 401 }); } }),
    data,
  });
  assert.equal(await guest.getSession(), null, "401 means signed out, not unreachable");
  assert.equal(guest.hasDatabaseContact(), false);

  const offline = createNeonStore({
    config,
    auth: fakeAuth({ async getSession() { throw new Error("network down"); } }),
    data,
  });
  await assert.rejects(() => offline.getSession(), /network down/, "a real failure must surface as unreachable");
});

test("a signed-in session verifies the database through current_profile", async () => {
  const data = fakeData(async (name) =>
    name === "current_profile" ? { role: "buyer", isAdmin: false, needsProfile: false, displayName: "Buyer One" } : {},
  );
  const store = createNeonStore({ config, auth: fakeAuth(), data });

  const session = await store.getSession();
  assert.ok(session, "the signed-in session is returned");
  assert.equal(data.calls[0].name, "current_profile");
  assert.equal(store.hasDatabaseContact(), true, "the Data API answered, so the banner may say connected");
});

test("the boot banner for a guest reports auth-only instead of a connected database", async () => {
  const data = fakeData();
  const store = createNeonStore({ config, auth: fakeAuth({ async getSession() { return null; } }), data });

  let sessionError = null;
  try {
    await store.getSession();
  } catch (error) {
    sessionError = error;
  }
  const environment = describeEnvironment(config, {
    reachable: !sessionError,
    databaseVerified: store.hasDatabaseContact(),
  });

  assert.equal(environment.state, "auth-only");
  assert.doesNotMatch(environment.message, /stored in the database/i);
  assert.match(environment.message, /Database access is verified when you sign in/i);

  const signedIn = createNeonStore({
    config,
    auth: fakeAuth(),
    data: fakeData(async (name) => (name === "current_profile" ? { role: "buyer" } : {})),
  });
  await signedIn.getSession();
  assert.equal(
    describeEnvironment(config, { reachable: true, databaseVerified: signedIn.hasDatabaseContact() }).state,
    "live",
  );
});

test("session exposes the database role and admin label, never a browser-supplied role", async () => {
  const data = fakeData(async (name) => {
    assert.equal(name, "current_profile");
    return { userId: "user_1", role: "provider", displayName: "Buyer One", isAdmin: true };
  });
  const store = createNeonStore({ config, auth: fakeAuth(), data });
  const session = await store.getSession();
  assert.equal(session.id, "user_1");
  assert.equal(session.role, "provider");
  assert.deepEqual(session.labels, ["admin"]);
  assert.equal(session.demo, false);
});

test("sign-up validates locally and requests email verification", async () => {
  const data = fakeData();
  const auth = fakeAuth({
    async signUp() {
      return { ok: true, user: { id: "user_1", email: "buyer@example.com", emailVerified: false }, requiresVerification: true };
    },
  });
  const store = createNeonStore({ config, auth, data });
  const invalid = await store.signUp({ email: "not-an-email", password: "short", name: "", role: "buyer" });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.length >= 3);

  const created = await store.signUp({ email: "buyer@example.com", password: "a-long-unique-password", name: "Buyer", role: "provider" });
  assert.equal(created.ok, true);
  assert.equal(created.requiresVerification, true);
  assert.equal(created.role, "provider");
  assert.equal(data.calls.length, 0, "no profile write before the email is verified");
});

test("sign-up stores the chosen role in the matchbrief profile after a session exists", async () => {
  const data = fakeData(async (name) => {
    if (name === "upsert_profile") return { role: "provider" };
    if (name === "current_profile") return { userId: "user_1", role: "provider", displayName: "Buyer One", isAdmin: false };
    return {};
  });
  const store = createNeonStore({ config, auth: fakeAuth(), data });
  const result = await store.signUp({ email: "buyer@example.com", password: "a-long-unique-password", name: "Buyer One", role: "provider" });
  assert.equal(result.ok, true);
  const profileCall = data.calls.find((call) => call.name === "upsert_profile");
  assert.deepEqual(profileCall.args, { p_role: "provider", p_display_name: "Buyer One" });
  assert.equal(result.user.role, "provider");
});

test("unverified sign-in returns the verification state instead of a fake session", async () => {
  const auth = fakeAuth({
    async signIn() {
      throw new NeonAuthError("Verify your email", { status: 403, code: "EMAIL_NOT_VERIFIED" });
    },
  });
  const store = createNeonStore({ config, auth, data: fakeData() });
  const result = await store.signIn({ email: "buyer@example.com", password: "secret" });
  assert.equal(result.ok, false);
  assert.equal(result.requiresVerification, true);
  assert.equal(result.email, "buyer@example.com");
});

test("buyer brief submission uses the database RPC and never falls back to local storage", async () => {
  const data = fakeData(async (name, args) => {
    assert.equal(name, "create_buyer_request");
    assert.equal(args.p_brief.projectTitle, validSubmission.brief.projectTitle);
    assert.equal(args.p_contact.contactEmail, validSubmission.contact.contactEmail);
    assert.equal(args.p_consent.contactShare, true);
    return { ok: true, request: { id: "req_1" }, matches: [{ id: "m1" }], meta: { matchingVersion: "rules-v1-sql" } };
  });
  const store = createNeonStore({ config, auth: fakeAuth(), data });
  const result = await store.createBuyerRequest(validSubmission);
  assert.equal(result.ok, true);
  assert.equal(result.request.id, "req_1");
  assert.equal(data.calls.length, 1);
});

test("backend unavailability fails closed with BACKEND_UNAVAILABLE", async () => {
  const data = fakeData(async () => {
    throw new NeonDataError("The MatchBrief backend could not be reached.", { status: 0, code: "BACKEND_UNAVAILABLE" });
  });
  const store = createNeonStore({ config, auth: fakeAuth(), data });
  const result = await store.createBuyerRequest(validSubmission);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "BACKEND_UNAVAILABLE");
});

test("SQL application errors keep their code and human detail", async () => {
  const data = fakeData(async () => {
    throw new NeonDataError("FORBIDDEN", { status: 403, code: "42501", details: "This opportunity is not available to your account." });
  });
  const store = createNeonStore({ config, auth: fakeAuth(), data });
  const result = await store.expressInterest("opp_1");
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "FORBIDDEN");
  assert.equal(result.errors[0].message, "This opportunity is not available to your account.");
});

test("public directory reads are token-free and mapped to public provider fields", async () => {
  const data = fakeData(async (name, args, options) => {
    assert.equal(name, "public_provider_directory");
    assert.equal(options.auth, false);
    return [{ id: "p1", slug: "studio", name: "Studio", contactEmail: "private@example.com", verificationStatus: "verified" }];
  });
  const store = createNeonStore({ config, auth: fakeAuth(), data });
  const providers = await store.listProviderDirectory({ category: "web_development" });
  assert.equal(providers.length, 1);
  assert.equal(providers[0].name, "Studio");
  assert.equal(providers[0].contactEmail, undefined);
});

test("payments stay disabled and demo sessions are refused in Neon mode", async () => {
  const store = createNeonStore({ config, auth: fakeAuth(), data: fakeData() });
  const payment = await store.requestPlanChange("growth");
  assert.equal(payment.ok, false);
  assert.equal(payment.code, "PAYMENTS_DISABLED");
  const demo = await store.startDemoSession("buyer");
  assert.equal(demo.ok, false);
  assert.equal(demo.errors[0].code, "demo_disabled");
});

test("mapNeonError never exposes raw backend details as a secret", () => {
  const mapped = mapNeonError(new NeonDataError("RATE_LIMITED", { status: 400, code: "P0001", details: "Too many briefs." }));
  assert.equal(mapped.errors[0].code, "RATE_LIMITED");
  assert.equal(mapped.errors[0].message, "Too many briefs.");
  const authRequired = mapNeonError(new NeonDataError("AUTH_REQUIRED", { status: 401, code: "AUTH_REQUIRED" }));
  assert.equal(authRequired.errors[0].code, "AUTH_REQUIRED");
});
