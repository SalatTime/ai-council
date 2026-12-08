import test from "node:test";
import assert from "node:assert/strict";
import { createPaymentService } from "../js/payments.js";
import { detectSpam, isDuplicateRequest, validateAbuseReport, validateContactMessage } from "../js/validation.js";
import { createStore, validSubmission } from "./helpers.js";

test("honeypot and link-flood submissions are blocked before storage", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  const honeypot = store.createBuyerRequest({ ...validSubmission, honeypot: "bot" });
  assert.equal(honeypot.ok, false);
  assert.equal(store._state.buyerRequests.length, 0);
  const linkFlood = store.createBuyerRequest({
    ...validSubmission,
    brief: {
      ...validSubmission.brief,
      projectSummary: "See https://a.example https://b.example https://c.example https://d.example for the project context and deliverables.",
    },
  });
  assert.equal(linkFlood.ok, false);
  assert.equal(store._state.buyerRequests.length, 0);
});

test("duplicate briefs inside the window are rejected", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  assert.equal(store.createBuyerRequest(validSubmission).ok, true);
  const duplicate = store.createBuyerRequest(validSubmission);
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((error) => error.code === "duplicate"));
});

test("spam detection returns transparent reasons without deciding eligibility", () => {
  assert.deepEqual(detectSpam({ honeypot: "x" }).reasons, ["honeypot"]);
  assert.ok(detectSpam({ projectSummary: "https://a https://b https://c https://d" }).reasons.includes("too_many_links"));
  assert.ok(detectSpam({ projectSummary: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }).reasons.includes("mostly_uppercase"));
  assert.ok(detectSpam({ projectSummary: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }).reasons.includes("repeated_characters"));
});

test("abuse reports require a target and a factual description", () => {
  const base = { targetType: "provider", targetId: "prov_1", reason: "spam", details: "Repeated unrelated messages after an approved intro.", honeypot: "" };
  assert.equal(validateAbuseReport(base).ok, true);
  assert.equal(validateAbuseReport({ ...base, targetId: "" }).ok, false);
  assert.equal(validateAbuseReport({ ...base, details: "bad" }).ok, false);
});

test("contact messages are validated and stored", async () => {
  const store = createStore();
  const result = store.createContactMessage({
    name: "Alex",
    email: "alex@example.com",
    topic: "privacy",
    message: "I would like to understand how contact sharing consent is recorded.",
    honeypot: "",
  });
  assert.equal(result.ok, true);
  assert.equal(store._state.contactMessages.length, 1);
});

test("a provider cannot express interest twice in the same opportunity", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  store.createBuyerRequest(validSubmission);
  await store.startDemoSession("provider");
  const opportunity = store.listProviderOpportunities()[0];
  assert.equal(store.expressInterest(opportunity.id).ok, true);
  const second = store.expressInterest(opportunity.id);
  assert.equal(second.ok, false);
  assert.ok(second.errors.some((error) => error.code === "exists"));
});

test("an intro cannot be approved twice", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  store.createBuyerRequest(validSubmission);
  await store.startDemoSession("provider");
  const opportunity = store.listProviderOpportunities()[0];
  store.expressInterest(opportunity.id);
  await store.startDemoSession("buyer");
  const intro = store.listBuyerIntros()[0];
  assert.equal(store.approveIntro(intro.id).ok, true);
  const second = store.approveIntro(intro.id);
  assert.equal(second.ok, false);
  assert.ok(second.errors.some((error) => error.code === "invalid_state"));
});

test("suspending a provider removes it from the public directory", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  await store.enableDemoAdmin();
  const before = store.listProviderDirectory({ search: "Northstar" });
  assert.equal(before.length, 1);
  assert.equal(store.adminSetProviderStatus(before[0].id, "suspended").ok, true);
  assert.equal(store.listProviderDirectory({ search: "Northstar" }).length, 0);
});

test("payment service never calls a billing provider", async () => {
  const calls = [];
  const payments = createPaymentService({
    flags: { PAYMENT_ENABLED: false },
    audit: (action) => calls.push(action),
  });
  assert.equal(payments.enabled, false);
  const result = await payments.requestUpgrade("growth");
  assert.equal(result.ok, false);
  assert.equal(result.code, "PAYMENTS_DISABLED");
  assert.ok(calls.includes("billing.request_blocked"));
});

test("payment service still fails closed if the flag is enabled without a provider", async () => {
  const payments = createPaymentService({ flags: { PAYMENT_ENABLED: true } });
  const result = await payments.requestUpgrade("growth");
  assert.equal(result.ok, false);
  assert.equal(result.code, "PAYMENT_PROVIDER_NOT_CONFIGURED");
});

test("duplicate detection ignores requests outside the window", () => {
  const now = Date.parse("2026-12-08T10:00:00.000Z");
  const old = [{ projectTitle: "Same", projectSummary: "Same summary", createdAt: new Date(now - 3600000).toISOString() }];
  assert.equal(isDuplicateRequest(old, { projectTitle: "Same", projectSummary: "Same summary" }, 600000, now), false);
});
