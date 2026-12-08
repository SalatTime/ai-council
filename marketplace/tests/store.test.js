import test from "node:test";
import assert from "node:assert/strict";
import { createStore, validProvider, validSubmission } from "./helpers.js";

test("demo sign-up, sign-out and sign-in work with hashed passwords", async () => {
  const store = createStore();
  const created = await store.signUp({
    email: "buyer@example.com",
    password: "a-long-unique-password-42",
    name: "Buyer One",
    role: "buyer",
  });
  assert.equal(created.ok, true);
  assert.equal(store.getSession().email, "buyer@example.com");
  store.signOut();
  assert.equal(store.getSession(), null);
  const wrong = await store.signIn({ email: "buyer@example.com", password: "wrong-password" });
  assert.equal(wrong.ok, false);
  const signedIn = await store.signIn({ email: "buyer@example.com", password: "a-long-unique-password-42" });
  assert.equal(signedIn.ok, true);
  const user = store._state.users.find((item) => item.email === "buyer@example.com");
  assert.notEqual(user.passwordHash, "a-long-unique-password-42");
  assert.ok(user.salt);
});

test("buyer submission creates a contact-free request, private contact, matches and opportunities", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  const result = store.createBuyerRequest(validSubmission);
  assert.equal(result.ok, true);
  assert.ok(result.matches.length > 0);
  assert.ok(result.matches.length <= 3);
  assert.equal(result.request.contactEmail, undefined);
  assert.equal(result.request.contactName, undefined);
  assert.equal(store._state.requestContacts.length, 1);
  assert.equal(store._state.requestContacts[0].contactEmail, "alex@buyer.example");
  assert.ok(store._state.opportunities.length >= 1);
  for (const opportunity of store._state.opportunities) {
    assert.equal(opportunity.contactEmail, undefined);
    assert.equal(opportunity.contactName, undefined);
    assert.equal(opportunity.buyerUserId, undefined);
  }
});

test("a provider sees an anonymised opportunity with no contact or raw free-text before approval", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  const piiSummary = "Acme Robotics Ltd is planning a confidential launch. Contact Jane Doe at jane@acme.example or +44 20 7946 0000. Internal wiki: https://acme.example/secret";
  const submission = {
    ...validSubmission,
    brief: {
      ...validSubmission.brief,
      projectTitle: "Acme Robotics Ltd confidential launch",
      projectSummary: piiSummary,
    },
  };
  assert.equal(store.createBuyerRequest(submission).ok, true);
  await store.startDemoSession("provider");
  const opportunities = store.listProviderOpportunities();
  assert.ok(opportunities.length >= 1);
  for (const opportunity of opportunities) {
    assert.equal(opportunity.contactUnlocked, false);
    assert.equal(opportunity.contact, null);
    assert.equal(opportunity.brief.contactEmail, undefined);
    assert.equal(opportunity.brief.projectTitle, undefined);
    assert.equal(opportunity.brief.projectSummary, undefined);
    const serialised = JSON.stringify(opportunity);
    assert.equal(serialised.includes("alex@buyer.example"), false);
    assert.equal(serialised.includes("Acme Robotics"), false);
    assert.equal(serialised.includes("Jane Doe"), false);
    assert.equal(serialised.includes("jane@acme.example"), false);
    assert.equal(serialised.includes("+44 20 7946 0000"), false);
    assert.equal(serialised.includes("https://acme.example/secret"), false);
  }
  await store.startDemoSession("buyer");
  const [ownRequest] = store.listBuyerRequests();
  assert.equal(ownRequest.projectTitle, "Acme Robotics Ltd confidential launch");
  assert.equal(ownRequest.projectSummary, piiSummary);
});

test("provider cannot express interest in another provider's opportunity", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  assert.equal(store.createBuyerRequest(validSubmission).ok, true);
  await store.startDemoSession("provider");
  const currentProviderId = store.getSession().id;
  const other = store._state.opportunities.find((item) => item.providerUserId !== currentProviderId);
  assert.ok(other, "expected an opportunity for another provider");
  const result = store.expressInterest(other.id);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "forbidden");
});

test("buyer approval creates a consent record and only then reveals contact to the provider", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  assert.equal(store.createBuyerRequest(validSubmission).ok, true);
  await store.startDemoSession("provider");
  const opportunity = store.listProviderOpportunities()[0];
  const interest = store.expressInterest(opportunity.id);
  assert.equal(interest.ok, true);
  assert.equal(store.listProviderOpportunities()[0].contactUnlocked, false);

  await store.startDemoSession("buyer");
  const intro = store.listBuyerIntros()[0];
  assert.equal(intro.status, "requested");
  const approved = store.approveIntro(intro.id);
  assert.equal(approved.ok, true);
  assert.equal(approved.share.contactEmail, "alex@buyer.example");
  assert.ok(approved.share.approvedAt);

  await store.startDemoSession("provider");
  const after = store.listProviderOpportunities().find((item) => item.id === opportunity.id);
  assert.equal(after.contactUnlocked, true);
  assert.equal(after.contact.contactEmail, "alex@buyer.example");
  assert.equal(after.contact.consentVersion, "2026-12-pilot");
});

test("declining an intro does not reveal contact details", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  store.createBuyerRequest(validSubmission);
  await store.startDemoSession("provider");
  const opportunity = store.listProviderOpportunities()[0];
  store.expressInterest(opportunity.id);
  await store.startDemoSession("buyer");
  const intro = store.listBuyerIntros()[0];
  assert.equal(store.declineIntro(intro.id).ok, true);
  await store.startDemoSession("provider");
  const after = store.listProviderOpportunities().find((item) => item.id === opportunity.id);
  assert.equal(after.contactUnlocked, false);
  assert.equal(after.contact, null);
});

test("a buyer cannot approve another buyer's intro", async () => {
  const store = createStore();
  await store.signUp({ email: "buyer1@example.com", password: "a-long-unique-password-42", name: "Buyer One", role: "buyer" });
  store.createBuyerRequest(validSubmission);
  await store.startDemoSession("provider");
  const opportunity = store.listProviderOpportunities()[0];
  store.expressInterest(opportunity.id);
  const intro = store._state.introRequests[0];

  await store.signUp({ email: "buyer2@example.com", password: "a-long-unique-password-43", name: "Buyer Two", role: "buyer" });
  const result = store.approveIntro(intro.id);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "forbidden");
});

test("provider onboarding stays private until an admin verifies it", async () => {
  const store = createStore();
  await store.signUp({ email: "provider@example.com", password: "a-long-unique-password-42", name: "Provider One", role: "provider" });
  const submitted = store.submitProviderProfile(validProvider);
  assert.equal(submitted.ok, true);
  assert.equal(submitted.status, "pending");
  assert.equal(store.listProviderDirectory({ search: "Test Studio" }).length, 0);

  await store.enableDemoAdmin();
  const admin = store.getAdminData();
  assert.ok(admin.pendingProviders.some((provider) => provider.name === "Test Studio"));
  const verified = store.adminSetProviderStatus(submitted.profile.id, "verified");
  assert.equal(verified.ok, true);
  assert.equal(store.listProviderDirectory({ search: "Test Studio" }).length, 1);
  assert.ok(store.getAdminData().auditLog.some((event) => event.action === "admin.provider_status"));
});

test("non-admin cannot load moderation data", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  assert.throws(() => store.getAdminData(), (error) => {
    assert.equal(error.code, "FORBIDDEN");
    return true;
  });
});

test("payments are disabled and no subscription is created", async () => {
  const store = createStore();
  await store.startDemoSession("provider");
  const result = store.requestPlanChange("growth");
  assert.equal(result.ok, false);
  assert.equal(result.code, "PAYMENTS_DISABLED");
  assert.equal(store.getMembership().planId, "free");
});

test("buyer request rate limit blocks the sixth brief in an hour", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  for (let index = 0; index < 5; index += 1) {
    const result = store.createBuyerRequest({
      ...validSubmission,
      brief: { ...validSubmission.brief, projectTitle: `Unique project ${index}`, projectSummary: `Unique project summary number ${index} with enough detail to pass validation and avoid duplicate detection.` },
    });
    assert.equal(result.ok, true, `request ${index} should pass`);
  }
  const blocked = store.createBuyerRequest({
    ...validSubmission,
    brief: { ...validSubmission.brief, projectTitle: "Unique project 6", projectSummary: "Unique project summary number six with enough detail to pass validation and avoid duplicate detection." },
  });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.errors.some((error) => error.code === "rate_limited"));
});

test("abuse report rate limit blocks the fourth report in an hour", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  const report = {
    targetType: "provider",
    targetId: "prov_northstar_web",
    reason: "spam",
    details: "This profile repeatedly sends unrelated messages to buyers after an intro.",
    honeypot: "",
  };
  assert.equal(store.createAbuseReport(report).ok, true);
  assert.equal(store.createAbuseReport(report).ok, true);
  assert.equal(store.createAbuseReport(report).ok, true);
  const blocked = store.createAbuseReport(report);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.errors.some((error) => error.code === "rate_limited"));
});

test("empty states return empty collections without throwing", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  assert.deepEqual(store.listBuyerRequests(), []);
  assert.deepEqual(store.listBuyerIntros(), []);
  await store.startDemoSession("provider");
  assert.deepEqual(store.listProviderOpportunities(), []);
});

test("export includes the signed-in user's data and deletion clears it", async () => {
  const store = createStore();
  await store.startDemoSession("buyer");
  store.createBuyerRequest(validSubmission);
  const exported = store.exportMyData();
  assert.equal(exported.requests.length, 1);
  assert.equal(exported.contacts.length, 1);
  const deleted = store.deleteMyDemoData();
  assert.equal(deleted.ok, true);
  assert.deepEqual(store.listBuyerRequests(), []);
  assert.equal(store._state.requestContacts.length, 0);
});

test("provider profile lookup is awaitable for dashboard consumers", async () => {
  const store = createStore();
  await store.startDemoSession("provider");
  const profile = await store.getMyProviderProfile();
  assert.ok(profile);
  assert.equal(profile.name, "Northstar Web Studio");
});
