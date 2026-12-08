import test from "node:test";
import assert from "node:assert/strict";
import { createTestDatabase, makeAdmin, seedProfile } from "./neon-db.js";
import { createNeonStore } from "../js/neon-store.js";
import { validBrief, validContact, validProvider } from "./helpers.js";

/*
 * End-to-end client contract test.
 *
 * The real browser modules (neon-auth.js, neon-data.js, neon-store.js) run
 * against:
 *   - a stub Neon Auth HTTP surface that follows the documented Better Auth
 *     routes and issues short-lived JWTs, and
 *   - the real matchbrief migration executed by PGlite, exposed through a
 *     PostgREST-compatible /rpc shim that switches roles from the JWT exactly
 *     like the Data API does.
 *
 * No network call leaves the process and no real Neon project is touched.
 */

const AUTH_URL = "https://ep-test-123.neonauth.example/db/auth";
const DATA_URL = "https://ep-test-123.apirest.example/db/rest/v1";

function base64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeJwt(payload) {
  return `${base64url({ alg: "none", typ: "JWT" })}.${base64url(payload)}.test-signature`;
}

function decodeJwt(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function jsonResponse(status, body, headers = {}) {
  return new Response(body === undefined ? "" : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

class StubNeon {
  constructor(db) {
    this.db = db;
    this.users = new Map();
    this.passwords = new Map();
    this.verified = new Map();
    this.otp = new Map();
    this.sessionUserId = null;
    this.requests = [];
    this.nextId = 1;
  }

  addUser({ email, password, verified = false }) {
    const id = `user_${this.nextId++}`;
    this.users.set(email, { id, email, name: email.split("@")[0] });
    this.passwords.set(email, password);
    this.verified.set(email, verified);
    return id;
  }

  jwtFor(userId, role = "authenticated") {
    return makeJwt({ sub: userId, role, exp: Math.floor(Date.now() / 1000) + 3600 });
  }

  async fetch(url, init = {}) {
    const target = String(url);
    const method = String(init.method || "GET").toUpperCase();
    this.requests.push({ url: target, method, body: init.body, headers: init.headers || {} });
    if (target.startsWith(AUTH_URL)) return this.handleAuth(target.slice(AUTH_URL.length), method, init);
    if (target.startsWith(DATA_URL)) return this.handleData(target.slice(DATA_URL.length), method, init);
    throw new Error(`Unexpected network call in test: ${target}`);
  }

  async handleAuth(path, method, init) {
    const body = init.body ? JSON.parse(init.body) : {};
    if (path === "/sign-up/email" && method === "POST") {
      if (this.users.has(body.email)) return jsonResponse(422, { message: "User already exists" });
      const id = this.addUser({ email: body.email, password: body.password, verified: false });
      this.otp.set(body.email, "123456");
      return jsonResponse(200, { user: { id, email: body.email, name: body.name, emailVerified: false } });
    }
    if (path === "/sign-in/email" && method === "POST") {
      if (this.passwords.get(body.email) !== body.password) {
        return jsonResponse(401, { message: "Invalid email or password" });
      }
      if (!this.verified.get(body.email)) return jsonResponse(403, { message: "Email not verified" });
      const user = this.users.get(body.email);
      this.sessionUserId = user.id;
      return jsonResponse(
        200,
        { session: { id: `sess_${user.id}` }, user: { ...user, emailVerified: true } },
        { "set-auth-jwt": this.jwtFor(user.id) },
      );
    }
    if (path === "/get-session" && method === "GET") {
      if (!this.sessionUserId) return jsonResponse(200, null);
      const user = [...this.users.values()].find((item) => item.id === this.sessionUserId);
      if (!user) return jsonResponse(200, null);
      return jsonResponse(
        200,
        { session: { id: `sess_${user.id}` }, user: { ...user, emailVerified: true } },
        { "set-auth-jwt": this.jwtFor(user.id) },
      );
    }
    if (path === "/email-otp/verify-email" && method === "POST") {
      if (!this.users.has(body.email)) return jsonResponse(404, { message: "Unknown email" });
      if (this.otp.get(body.email) !== body.otp) return jsonResponse(400, { message: "Invalid code" });
      this.verified.set(body.email, true);
      this.otp.delete(body.email);
      const user = this.users.get(body.email);
      this.sessionUserId = user.id;
      return jsonResponse(
        200,
        { session: { id: `sess_${user.id}` }, user: { ...user, emailVerified: true } },
        { "set-auth-jwt": this.jwtFor(user.id) },
      );
    }
    if (path === "/email-otp/send-verification-otp" && method === "POST") {
      this.otp.set(body.email, "123456");
      return jsonResponse(200, {});
    }
    if (path === "/token/anonymous" && method === "GET") {
      return jsonResponse(200, {
        token: makeJwt({ role: "anonymous", exp: Math.floor(Date.now() / 1000) + 3600 }),
      });
    }
    if (path === "/sign-out" && method === "POST") {
      this.sessionUserId = null;
      return jsonResponse(200, {});
    }
    return jsonResponse(404, { message: `Unhandled auth route ${method} ${path}` });
  }

  async handleData(path, method, init) {
    if (!path.startsWith("/rpc/")) return jsonResponse(404, { message: "Only RPC is exercised in this test" });
    const name = decodeURIComponent(path.slice("/rpc/".length));
    const args = init.body ? JSON.parse(init.body) : {};
    const authorization = init.headers?.Authorization || "";
    const claims = decodeJwt(authorization.replace(/^Bearer\s+/i, ""));
    const role = claims?.role === "authenticated" ? "authenticated" : "anon";

    const meta = await this.db.query(
      `select p.proargnames as names
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'matchbrief' and p.proname = $1`,
      [name],
    );
    if (meta.rows.length !== 1) return jsonResponse(404, { code: "PGRST202", message: `Unknown function ${name}` });
    const argNames = meta.rows[0].names || [];
    const unknown = Object.keys(args).filter((key) => !argNames.includes(key));
    if (unknown.length) return jsonResponse(400, { code: "PGRST202", message: `Unknown argument ${unknown[0]}` });

    const used = argNames.filter((argName) => Object.prototype.hasOwnProperty.call(args, argName));
    const values = used.map((argName) => {
      const value = args[argName];
      return value !== null && typeof value === "object" ? JSON.stringify(value) : value;
    });
    const signature = used.map((argName, index) => `"${argName}" => $${index + 1}`).join(", ");
    const sql = `select matchbrief."${name}"(${signature}) as result`;

    try {
      await this.db.exec("reset role;");
      await this.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims || {})]);
      await this.db.exec(`set role ${role};`);
      const result = await this.db.query(sql, values);
      return jsonResponse(200, result.rows[0]?.result ?? null);
    } catch (error) {
      const status = error.code === "42501" ? 403 : 400;
      return jsonResponse(status, {
        code: error.code || "P0001",
        message: error.message,
        details: error.detail || "",
        hint: error.hint || "",
      });
    } finally {
      await this.db.exec("reset role;");
    }
  }
}

function createStore(stub) {
  return createNeonStore({
    config: { mode: "neon", neon: { authUrl: AUTH_URL, dataApiUrl: DATA_URL }, flags: { PAYMENT_ENABLED: false } },
    fetchImpl: (url, init) => stub.fetch(url, init),
  });
}

async function signedInBuyer(stub, email = "buyer@example.test") {
  const store = createStore(stub);
  const signUp = await store.signUp({ email, password: "a-long-unique-password", name: "Buyer One", role: "buyer" });
  assert.equal(signUp.requiresVerification, true);
  const verified = await store.verifyEmail({ email, otp: "123456", role: "buyer", name: "Buyer One" });
  assert.equal(verified.ok, true);
  return store;
}

async function signedInProvider(stub, email, profile) {
  const store = createStore(stub);
  const signUp = await store.signUp({ email, password: "a-long-unique-password", name: "Provider One", role: "provider" });
  assert.equal(signUp.requiresVerification, true);
  const verified = await store.verifyEmail({ email, otp: "123456", role: "provider", name: "Provider One" });
  assert.equal(verified.ok, true);
  if (profile) {
    const submitted = await store.submitProviderProfile(profile);
    assert.equal(submitted.ok, true);
    return { store, providerId: submitted.profile.id };
  }
  return { store };
}

test("anonymous visitors can read the public directory but cannot read buyer data", async () => {
  const t = await createTestDatabase();
  const stub = new StubNeon(t.db);
  try {
    await seedProfile(t, "prov1", "provider", "Studio One");
    await t.asUser("prov1");
    const submitted = (
      await t.db.query("select matchbrief.submit_provider_profile($1::jsonb) as result", [
        JSON.stringify({ ...validProvider, slug: "studio-one" }),
      ])
    ).rows[0].result;
    await makeAdmin(t, "admin1");
    await t.asUser("admin1");
    await t.db.query("select matchbrief.admin_set_provider_status($1::uuid, 'verified')", [submitted.profile.id]);

    const store = createStore(stub);
    assert.equal(await store.getSession(), null, "no cookie means no session");

    const directory = await store.listProviderDirectory({});
    assert.equal(directory.length, 1);
    assert.equal(directory[0].name, validProvider.name);
    assert.equal(directory[0].contactEmail, undefined, "directory never exposes the provider contact email");

    const anonCall = stub.requests.find((request) => request.url.endsWith("/token/anonymous"));
    assert.ok(anonCall, "anonymous reads use the documented anonymous token route");
    assert.equal(anonCall.init?.credentials, undefined);
    assert.equal(anonCall.headers.Authorization, undefined, "the anonymous token request is unauthenticated");

    let error;
    try {
      await store.listBuyerRequests();
    } catch (thrown) {
      error = thrown;
    }
    assert.ok(error, "anonymous buyer_requests must fail");
    assert.equal(error.errors[0].code, "AUTH_REQUIRED");
  } finally {
    await t.close();
  }
});

test("buyer signup, verification and brief creation stay owner-scoped", async () => {
  const t = await createTestDatabase();
  const stub = new StubNeon(t.db);
  try {
    const store = createStore(stub);
    const signUp = await store.signUp({ email: "buyer@example.test", password: "a-long-unique-password", name: "Buyer One", role: "buyer" });
    assert.equal(signUp.ok, true);
    assert.equal(signUp.requiresVerification, true);
    assert.ok(!stub.requests.some((request) => request.url.includes("/rpc/upsert_profile")), "no profile write before verification");

    const badOtp = await store.verifyEmail({ email: "buyer@example.test", otp: "000000", role: "buyer", name: "Buyer One" });
    assert.equal(badOtp.ok, false);

    const verified = await store.verifyEmail({ email: "buyer@example.test", otp: "123456", role: "buyer", name: "Buyer One" });
    assert.equal(verified.ok, true);
    assert.equal(verified.user.role, "buyer");
    assert.equal(verified.user.emailVerified, true);

    // A browser-supplied identity must never reach the database RPC.
    const created = await store.createBuyerRequest({ ...validSubmission(), buyerUserId: "someone-else" });
    assert.equal(created.ok, true);
    assert.ok(created.request.id);
    const rpcCall = stub.requests.filter((request) => request.url.endsWith("/rpc/create_buyer_request")).at(-1);
    const sent = JSON.parse(rpcCall.body);
    assert.deepEqual(Object.keys(sent).sort(), ["p_brief", "p_consent", "p_contact"]);
    assert.equal(JSON.stringify(sent).includes("someone-else"), false);

    const mine = await store.listBuyerRequests();
    assert.equal(mine.length, 1);
    assert.equal(mine[0].projectTitle, validBrief.projectTitle);
    assert.equal(mine[0].contact.contactEmail, validContact.contactEmail);

    const other = await signedInBuyer(stub, "other-buyer@example.test");
    assert.deepEqual(await other.listBuyerRequests(), [], "a second buyer cannot see the first buyer's brief");
  } finally {
    await t.close();
  }
});

test("provider sees an anonymised opportunity and only receives contact after buyer approval", async () => {
  const t = await createTestDatabase();
  const stub = new StubNeon(t.db);
  try {
    const provider = await signedInProvider(stub, "provider@example.test", { ...validProvider, slug: "studio-one" });
    await makeAdmin(t, "admin1");
    await t.asUser("admin1");
    await t.db.query("select matchbrief.admin_set_provider_status($1::uuid, 'verified')", [provider.providerId]);

    const buyer = await signedInBuyer(stub);
    const created = await buyer.createBuyerRequest(validSubmission());
    assert.equal(created.ok, true);
    assert.ok(created.matches.length >= 1, "the verified provider must match the brief");

    const feed = await provider.store.listProviderOpportunities();
    assert.equal(feed.length, 1);
    const opportunity = feed[0];
    assert.equal(opportunity.contactUnlocked, false);
    assert.equal(opportunity.contact, null);
    const briefText = JSON.stringify(opportunity.brief);
    for (const secret of [validBrief.projectTitle, validBrief.companyName, validContact.contactEmail, validContact.contactName]) {
      assert.equal(briefText.includes(secret), false, `anonymised brief must not contain ${secret}`);
    }

    const interest = await provider.store.expressInterest(opportunity.id);
    assert.equal(interest.ok, true);

    const intros = await buyer.listBuyerIntros();
    assert.equal(intros.length, 1);
    assert.equal(intros[0].status, "requested");

    const stillLocked = await provider.store.listProviderOpportunities();
    assert.equal(stillLocked[0].contactUnlocked, false, "interest alone never unlocks contact");

    const approved = await buyer.approveIntro(intros[0].id);
    assert.equal(approved.ok, true);

    const unlocked = await provider.store.listProviderOpportunities();
    assert.equal(unlocked[0].contactUnlocked, true);
    assert.equal(unlocked[0].contact.contactEmail, validContact.contactEmail);
    assert.equal(unlocked[0].contact.companyName, validContact.companyName);

    const second = await signedInProvider(stub, "provider-two@example.test", { ...validProvider, name: "Second Studio", slug: "second-studio" });
    assert.deepEqual(await second.store.listProviderOpportunities(), [], "a second provider sees nothing from another provider's match");

    const forbidden = await second.store.expressInterest(opportunity.id);
    assert.equal(forbidden.ok, false, "a foreign opportunity must be rejected");
    assert.equal(forbidden.errors[0].code, "FORBIDDEN");
  } finally {
    await t.close();
  }
});

test("a provider cannot choose its own owner id or verification status", async () => {
  const t = await createTestDatabase();
  const stub = new StubNeon(t.db);
  try {
    const store = createStore(stub);
    await store.signUp({ email: "provider@example.test", password: "a-long-unique-password", name: "Provider One", role: "provider" });
    await store.verifyEmail({ email: "provider@example.test", otp: "123456", role: "provider", name: "Provider One" });

    const submitted = await store.submitProviderProfile({
      ...validProvider,
      slug: "sneaky-studio",
      ownerUserId: "someone-else",
      verificationStatus: "verified",
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.status, "pending", "a new profile is always pending");
    assert.equal(submitted.profile.verificationStatus, "pending");

    const call = stub.requests.filter((request) => request.url.endsWith("/rpc/submit_provider_profile")).at(-1);
    assert.equal(call.body.includes("someone-else"), false);
    assert.equal(call.body.includes("verificationStatus"), false);

    const directory = await store.listProviderDirectory({});
    assert.deepEqual(directory, [], "an unverified profile never reaches the public directory");
  } finally {
    await t.close();
  }
});

test("a buyer cannot approve another buyer's intro and a duplicate brief is rejected", async () => {
  const t = await createTestDatabase();
  const stub = new StubNeon(t.db);
  try {
    const provider = await signedInProvider(stub, "provider@example.test", { ...validProvider, slug: "studio-one" });
    await makeAdmin(t, "admin1");
    await t.asUser("admin1");
    await t.db.query("select matchbrief.admin_set_provider_status($1::uuid, 'verified')", [provider.providerId]);

    const buyer = await signedInBuyer(stub);
    const first = await buyer.createBuyerRequest(validSubmission());
    assert.equal(first.ok, true);

    const duplicate = await buyer.createBuyerRequest(validSubmission());
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.errors[0].code, "DUPLICATE");

    const feed = await provider.store.listProviderOpportunities();
    await provider.store.expressInterest(feed[0].id);

    const other = await signedInBuyer(stub, "other-buyer@example.test");
    const intros = await buyer.listBuyerIntros();
    const denied = await other.approveIntro(intros[0].id);
    assert.equal(denied.ok, false);
    assert.equal(denied.errors[0].code, "FORBIDDEN");

    const stillLocked = await provider.store.listProviderOpportunities();
    assert.equal(stillLocked[0].contactUnlocked, false);
  } finally {
    await t.close();
  }
});

test("a backend error is surfaced as a safe message and never as a raw stack", async () => {
  const t = await createTestDatabase();
  const stub = new StubNeon(t.db);
  try {
    const store = createStore(stub);
    const result = await store.signIn({ email: "missing@example.test", password: "a-long-unique-password" });
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].field, "auth");
    assert.equal(/stack|at Object|node:internal/i.test(result.errors[0].message), false);
  } finally {
    await t.close();
  }
});

function validSubmission() {
  return {
    brief: validBrief,
    contact: validContact,
    consentContactShare: true,
    consentPrivacy: true,
    consentTerms: true,
    honeypot: "",
  };
}
