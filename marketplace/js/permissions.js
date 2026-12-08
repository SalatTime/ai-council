/**
 * Permission helpers and privacy projections.
 *
 * Appwrite document permissions are the enforcement boundary. These helpers
 * make the intended policy explicit and keep contact data out of every
 * collection that a provider or the public can read.
 */

export const CONTACT_FIELDS = Object.freeze([
  "contactName",
  "contactEmail",
  "contactPhone",
  "contactRole",
  "buyerEmail",
  "buyerPhone",
  "email",
  "phone",
]);

export function ownerPermissions(userId) {
  if (!userId) throw new Error("userId is required");
  return [`read("user:${userId}")`, `update("user:${userId}")`, `delete("user:${userId}")`];
}

export function readOnlyOwnerPermissions(userId) {
  if (!userId) throw new Error("userId is required");
  return [`read("user:${userId}")`];
}

export function sharedReadPermissions(userIds) {
  return Array.from(new Set(userIds.filter(Boolean))).map((userId) => `read("user:${userId}")`);
}

export function publicReadPermissions() {
  return ['read("any")'];
}

export function authenticatedReadPermissions() {
  return ['read("users")'];
}

export function stripContactFields(record) {
  const source = record && typeof record === "object" ? record : {};
  const result = { ...source };
  for (const field of CONTACT_FIELDS) delete result[field];
  return result;
}

export function toBuyerRequestPublic(request) {
  const source = stripContactFields(request);
  delete source.contact;
  return source;
}

export function toProviderOpportunityView(opportunity, introShare = null) {
  const source = stripContactFields(opportunity);
  delete source.buyerUserId;
  delete source.contactConsent;
  delete source.contact;
  const result = {
    id: source.id || source.$id,
    requestId: source.requestId,
    providerUserId: undefined,
    brief: source.brief,
    score: source.score,
    reasons: source.reasons || [],
    uncertainties: source.uncertainties || [],
    status: source.status,
    createdAt: source.createdAt,
    contactUnlocked: false,
    contact: null,
  };
  delete result.providerUserId;
  if (introShare && introShare.approvedAt) {
    result.contactUnlocked = true;
    result.contact = {
      contactName: introShare.contactName,
      contactEmail: introShare.contactEmail,
      contactPhone: introShare.contactPhone,
      companyName: introShare.companyName,
      approvedAt: introShare.approvedAt,
      consentVersion: introShare.consentVersion,
    };
  }
  return result;
}

export function canAccessAdmin(user) {
  return Boolean(user && Array.isArray(user.labels) && user.labels.includes("admin"));
}

export function canManageProvider(user, provider) {
  if (!user || !provider) return false;
  return provider.ownerUserId === user.id || canAccessAdmin(user);
}

export function canApproveIntro(user, introRequest) {
  if (!user || !introRequest) return false;
  return introRequest.buyerUserId === user.id || canAccessAdmin(user);
}

export function canViewOpportunity(user, opportunity) {
  if (!user || !opportunity) return false;
  return opportunity.providerUserId === user.id || canAccessAdmin(user);
}

export function assertContactUnlockEnabled(flags) {
  if (!flags || flags.CONTACT_UNLOCK_ENABLED !== true) {
    const error = new Error("Contact sharing is disabled until the protected server-side unlock function is verified.");
    error.code = "CONTACT_UNLOCK_DISABLED";
    throw error;
  }
}

export function assertPaymentsDisabled(flags) {
  if (!flags || flags.PAYMENT_ENABLED !== false) {
    const error = new Error("Payments are not available in this pilot.");
    error.code = "PAYMENTS_DISABLED";
    throw error;
  }
}
