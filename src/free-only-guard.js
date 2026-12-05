/**
 * AI Council — Free-only dispatch guard.
 *
 * This module is deliberately fail-closed. It makes no network calls and
 * must be called by every server-side provider dispatch path.
 */

const ALLOWED_FREE_STATUSES = new Set([
  "VERIFIED_FREE",
  "FREE_WITH_RESTRICTIONS",
  "TRIAL_ONLY",
]);

const VALID_EVIDENCE_SOURCES = new Set([
  "provider_api",
  "provider_dashboard",
  "documented_limit_with_local_counter",
]);

function deny(reason, providerId = null) {
  return Object.freeze({ allowed: false, reason, providerId });
}

function validTimestamp(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Returns whether a provider may be dispatched to right now.
 *
 * Required snapshot fields are intentionally strict. Missing, stale, or
 * ambiguous quota/billing evidence means no dispatch.
 */
export function checkDispatchEligibility(snapshot, now = Date.now()) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return deny("PROVIDER_STATE_MISSING");
  }

  const providerId =
    typeof snapshot.providerId === "string" ? snapshot.providerId : null;

  if (snapshot.enabled !== true) {
    return deny("PROVIDER_DISABLED", providerId);
  }

  if (snapshot.dispatchHold === true) {
    return deny("PROVIDER_ON_HOLD", providerId);
  }

  if (snapshot.humanApproved !== true) {
    return deny("HUMAN_APPROVAL_REQUIRED", providerId);
  }

  if (!ALLOWED_FREE_STATUSES.has(snapshot.freeStatus)) {
    return deny("FREE_STATUS_NOT_APPROVED", providerId);
  }

  if (
    snapshot.freeStatus === "FREE_WITH_RESTRICTIONS" &&
    snapshot.restrictionsAcknowledged !== true
  ) {
    return deny("RESTRICTIONS_NOT_ACKNOWLEDGED", providerId);
  }

  if (
    snapshot.freeStatus === "TRIAL_ONLY" &&
    snapshot.trialApproved !== true
  ) {
    return deny("TRIAL_NOT_APPROVED", providerId);
  }

  if (snapshot.freeOnlyPolicyEnabled !== true) {
    return deny("FREE_ONLY_POLICY_NOT_ENABLED", providerId);
  }

  if (snapshot.officialEvidenceVerified !== true) {
    return deny("OFFICIAL_EVIDENCE_UNVERIFIED", providerId);
  }

  const registryEvidenceValidUntil = validTimestamp(snapshot.registryEvidenceValidUntil);
  if (registryEvidenceValidUntil === null || registryEvidenceValidUntil <= now) {
    return deny("OFFICIAL_EVIDENCE_EXPIRED", providerId);
  }

  const billing = snapshot.billing;
  if (!billing || billing.verification !== "no_paid_path_confirmed") {
    return deny("BILLING_STATE_UNVERIFIED", providerId);
  }

  if (
    billing.paidPathEnabled !== false ||
    billing.autoRechargeEnabled !== false
  ) {
    return deny("PAID_PATH_OR_AUTO_RECHARGE_ENABLED", providerId);
  }

  if (billing.cardRequired !== false || billing.cardPresent !== false) {
    return deny("CARD_REQUIRED_OR_PRESENT", providerId);
  }

  const quota = snapshot.quota;
  if (!quota || typeof quota !== "object") {
    return deny("QUOTA_STATE_UNKNOWN", providerId);
  }

  if (quota.state === "exhausted") {
    return deny("FREE_QUOTA_EXHAUSTED", providerId);
  }

  if (quota.state === "trial_expired") {
    return deny("FREE_TRIAL_EXPIRED", providerId);
  }

  if (quota.state !== "available") {
    return deny("QUOTA_STATE_UNKNOWN", providerId);
  }

  if (!VALID_EVIDENCE_SOURCES.has(quota.evidenceSource)) {
    return deny("QUOTA_EVIDENCE_INVALID", providerId);
  }

  const checkedAt = validTimestamp(quota.checkedAt);
  const validUntil = validTimestamp(quota.validUntil);
  if (checkedAt === null || validUntil === null || validUntil <= checkedAt) {
    return deny("QUOTA_EVIDENCE_INVALID", providerId);
  }

  if (checkedAt > now || validUntil <= now) {
    return deny("QUOTA_EVIDENCE_STALE", providerId);
  }

  const quotaUnit = quota.quotaUnit ?? "tokens";
  if (quotaUnit !== "tokens" && quotaUnit !== "micro_neurons") {
    return deny("QUOTA_UNIT_UNKNOWN", providerId);
  }
  const remainingUnits = Number.isSafeInteger(quota.remainingUnits)
    ? quota.remainingUnits
    : quotaUnit === "tokens"
      ? quota.remainingTokens
      : null;

  if (
    !Number.isSafeInteger(quota.remainingRequests) ||
    !Number.isSafeInteger(remainingUnits) ||
    quota.remainingRequests < 0 ||
    remainingUnits < 0
  ) {
    return deny("QUOTA_REMAINING_UNKNOWN", providerId);
  }

  if (quota.remainingRequests === 0 || remainingUnits === 0) {
    return deny("FREE_QUOTA_EXHAUSTED", providerId);
  }

  if (snapshot.freeStatus === "TRIAL_ONLY") {
    const trialEndsAt = validTimestamp(snapshot.trialEndsAt);
    if (trialEndsAt === null || trialEndsAt <= now) {
      return deny("FREE_TRIAL_EXPIRED", providerId);
    }
  }

  return Object.freeze({
    allowed: true,
    reason: "VERIFIED_FREE_ALLOWANCE_AVAILABLE",
    providerId,
  });
}

/**
 * Persist the returned snapshot before further scheduling.
 * A provider response indicating exhaustion, a rate limit, billing concern,
 * or an ambiguous dispatch outcome places that provider on hold.
 */
export function applyProviderStopSignal(snapshot, signal) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("A provider snapshot is required.");
  }

  const allowedSignals = new Set([
    "quota_exhausted",
    "trial_expired",
    "rate_limited",
    "billing_uncertain",
    "unknown_outcome",
  ]);

  if (!allowedSignals.has(signal)) {
    throw new TypeError("Unsupported provider stop signal.");
  }

  return {
    ...snapshot,
    dispatchHold: true,
    holdReason: signal,
    heldAt: new Date().toISOString(),
  };
}
