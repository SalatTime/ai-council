import test from "node:test";
import assert from "node:assert/strict";
import {
  assertContactUnlockEnabled,
  assertPaymentsDisabled,
  canAccessAdmin,
  canApproveIntro,
  canManageProvider,
  canViewOpportunity,
  ownerPermissions,
  publicReadPermissions,
  readOnlyOwnerPermissions,
  sharedReadPermissions,
  stripContactFields,
  toBuyerRequestPublic,
  toProviderOpportunityView,
} from "../js/permissions.js";

test("owner permissions are scoped to a single user id", () => {
  assert.deepEqual(ownerPermissions("user_1"), ['read("user:user_1")', 'update("user:user_1")', 'delete("user:user_1")']);
  assert.deepEqual(readOnlyOwnerPermissions("user_1"), ['read("user:user_1")']);
  assert.deepEqual(sharedReadPermissions(["user_1", "user_2", "user_1"]), ['read("user:user_1")', 'read("user:user_2")']);
  assert.deepEqual(publicReadPermissions(), ['read("any")']);
  assert.throws(() => ownerPermissions(""));
});

test("contact fields are stripped from public request records", () => {
  const record = {
    id: "req_1",
    projectTitle: "A project",
    contactName: "Alex",
    contactEmail: "alex@example.com",
    contactPhone: "+1 555 010 2030",
    companyName: "Example",
  };
  const publicRecord = toBuyerRequestPublic(record);
  assert.equal(publicRecord.contactEmail, undefined);
  assert.equal(publicRecord.contactName, undefined);
  assert.equal(publicRecord.contactPhone, undefined);
  assert.equal(publicRecord.projectTitle, "A project");
  assert.equal(stripContactFields(record).contactEmail, undefined);
});

test("provider opportunity view hides contact and raw free-text until a buyer-approved share exists", () => {
  const piiSummary = "Acme Robotics Ltd. Contact Jane Doe at jane@acme.example or +44 20 7946 0000. https://acme.example/secret";
  const opportunity = {
    id: "opp_1",
    requestId: "req_1",
    providerUserId: "provider_1",
    buyerUserId: "buyer_1",
    brief: { projectTitle: "Acme Robotics Ltd confidential launch", projectSummary: piiSummary },
    score: 90,
    reasons: ["Category match"],
    status: "new",
  };
  const locked = toProviderOpportunityView(opportunity);
  assert.equal(locked.contactUnlocked, false);
  assert.equal(locked.contact, null);
  assert.equal(locked.buyerUserId, undefined);
  assert.equal(locked.providerUserId, undefined);
  assert.equal(locked.contactEmail, undefined);
  assert.equal(locked.brief.projectTitle, undefined);
  assert.equal(locked.brief.projectSummary, undefined);
  assert.equal(JSON.stringify(locked).includes("Acme Robotics"), false);
  assert.equal(JSON.stringify(locked).includes("Jane Doe"), false);
  assert.equal(JSON.stringify(locked).includes("jane@acme.example"), false);
  assert.equal(JSON.stringify(locked).includes("+44 20 7946 0000"), false);
  assert.equal(JSON.stringify(locked).includes("https://acme.example/secret"), false);

  const approved = toProviderOpportunityView(opportunity, {
    approvedAt: "2026-12-08T10:00:00.000Z",
    contactName: "Alex",
    contactEmail: "alex@example.com",
    contactPhone: "+1 555 010 2030",
    companyName: "Example",
    consentVersion: "2026-12-pilot",
  });
  assert.equal(approved.contactUnlocked, true);
  assert.equal(approved.contact.contactEmail, "alex@example.com");
  assert.equal(approved.contact.consentVersion, "2026-12-pilot");
});

test("admin access requires the admin label", () => {
  assert.equal(canAccessAdmin({ id: "u1", labels: ["admin"] }), true);
  assert.equal(canAccessAdmin({ id: "u1", labels: [] }), false);
  assert.equal(canAccessAdmin({ id: "u1" }), false);
  assert.equal(canAccessAdmin(null), false);
});

test("ownership checks reject cross-account access", () => {
  const buyer = { id: "buyer_1" };
  const otherBuyer = { id: "buyer_2" };
  const intro = { buyerUserId: "buyer_1" };
  assert.equal(canApproveIntro(buyer, intro), true);
  assert.equal(canApproveIntro(otherBuyer, intro), false);
  assert.equal(canApproveIntro({ id: "admin_1", labels: ["admin"] }, intro), true);
  const provider = { id: "provider_1" };
  const opportunity = { providerUserId: "provider_1" };
  assert.equal(canViewOpportunity(provider, opportunity), true);
  assert.equal(canViewOpportunity({ id: "provider_2" }, opportunity), false);
  const ownedProvider = { ownerUserId: "provider_1" };
  assert.equal(canManageProvider(provider, ownedProvider), true);
  assert.equal(canManageProvider({ id: "provider_2" }, ownedProvider), false);
});

test("contact unlock fails closed when the flag is not explicitly enabled", () => {
  assert.throws(() => assertContactUnlockEnabled({ CONTACT_UNLOCK_ENABLED: false }), (error) => {
    assert.equal(error.code, "CONTACT_UNLOCK_DISABLED");
    return true;
  });
  assert.throws(() => assertContactUnlockEnabled({}), (error) => error.code === "CONTACT_UNLOCK_DISABLED");
  assert.doesNotThrow(() => assertContactUnlockEnabled({ CONTACT_UNLOCK_ENABLED: true }));
});

test("payments fail closed while the flag remains false", () => {
  assert.doesNotThrow(() => assertPaymentsDisabled({ PAYMENT_ENABLED: false }));
  assert.throws(() => assertPaymentsDisabled({ PAYMENT_ENABLED: true }), (error) => error.code === "PAYMENTS_DISABLED");
});
