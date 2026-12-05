import test from "node:test";
import assert from "node:assert/strict";
import {
  applyProviderStopSignal,
  checkDispatchEligibility,
} from "../src/free-only-guard.js";

const NOW = Date.parse("2026-12-04T19:00:00.000Z");

function eligibleProvider(overrides = {}) {
  return {
    providerId: "test-provider",
    enabled: true,
    freeStatus: "VERIFIED_FREE",
    freeOnlyPolicyEnabled: true,
    officialEvidenceVerified: true,
    registryEvidenceValidUntil: "2026-12-11T18:55:00.000Z",
    dispatchHold: false,
    humanApproved: true,
    billing: {
      verification: "no_paid_path_confirmed",
      paidPathEnabled: false,
      autoRechargeEnabled: false,
      cardRequired: false,
      cardPresent: false,
    },
    quota: {
      state: "available",
      evidenceSource: "provider_dashboard",
      checkedAt: "2026-12-04T18:55:00.000Z",
      validUntil: "2026-12-04T19:05:00.000Z",
      remainingRequests: 10,
      remainingTokens: 5000,
    },
    ...overrides,
  };
}

test("allows a provider only with fresh verified free quota and no paid path", () => {
  assert.deepEqual(
    checkDispatchEligibility(eligibleProvider(), NOW),
    {
      allowed: true,
      reason: "VERIFIED_FREE_ALLOWANCE_AVAILABLE",
      providerId: "test-provider",
    },
  );
});

test("blocks when the daily free quota is exhausted", () => {
  const provider = eligibleProvider({
    quota: { ...eligibleProvider().quota, state: "exhausted" },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "FREE_QUOTA_EXHAUSTED",
  );
});

test("blocks when the free trial has expired", () => {
  const provider = eligibleProvider({
    freeStatus: "TRIAL_ONLY",
    trialApproved: true,
    trialEndsAt: "2026-12-04T18:59:59.000Z",
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "FREE_TRIAL_EXPIRED",
  );
});

test("blocks a trial without a verified expiry timestamp", () => {
  const provider = eligibleProvider({
    freeStatus: "TRIAL_ONLY",
    trialApproved: true,
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "FREE_TRIAL_EXPIRED",
  );
});

test("blocks when quota state is unknown", () => {
  const provider = eligibleProvider({
    quota: { ...eligibleProvider().quota, state: "unknown" },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "QUOTA_STATE_UNKNOWN",
  );
});

test("blocks stale quota evidence instead of assuming a daily reset", () => {
  const provider = eligibleProvider({
    quota: {
      ...eligibleProvider().quota,
      validUntil: "2026-12-04T18:59:59.000Z",
    },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "QUOTA_EVIDENCE_STALE",
  );
});

test("blocks when remaining request or token allowance is zero", () => {
  const provider = eligibleProvider({
    quota: { ...eligibleProvider().quota, remainingRequests: 0 },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "FREE_QUOTA_EXHAUSTED",
  );
});

test("blocks when quota counters are missing or unknown", () => {
  const provider = eligibleProvider({
    quota: { ...eligibleProvider().quota, remainingTokens: null },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "QUOTA_REMAINING_UNKNOWN",
  );
});

test("blocks if paid fallback or automatic recharge is enabled", () => {
  const provider = eligibleProvider({
    billing: {
      ...eligibleProvider().billing,
      autoRechargeEnabled: true,
    },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "PAID_PATH_OR_AUTO_RECHARGE_ENABLED",
  );
});

test("blocks if a card is present or required", () => {
  const provider = eligibleProvider({
    billing: { ...eligibleProvider().billing, cardPresent: true },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "CARD_REQUIRED_OR_PRESENT",
  );
});

test("blocks when billing status is unverified", () => {
  const provider = eligibleProvider({
    billing: { ...eligibleProvider().billing, verification: "unknown" },
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "BILLING_STATE_UNVERIFIED",
  );
});

test("blocks disabled providers and providers on hold", () => {
  assert.equal(
    checkDispatchEligibility(eligibleProvider({ enabled: false }), NOW).reason,
    "PROVIDER_DISABLED",
  );
  assert.equal(
    checkDispatchEligibility(eligibleProvider({ dispatchHold: true }), NOW)
      .reason,
    "PROVIDER_ON_HOLD",
  );
});

test("a rate-limit or ambiguous outcome places the provider on hold", () => {
  const held = applyProviderStopSignal(eligibleProvider(), "rate_limited");
  assert.equal(held.dispatchHold, true);
  assert.equal(held.holdReason, "rate_limited");
  assert.equal(
    checkDispatchEligibility(held, NOW).reason,
    "PROVIDER_ON_HOLD",
  );

  const unknown = applyProviderStopSignal(
    eligibleProvider(),
    "unknown_outcome",
  );
  assert.equal(
    checkDispatchEligibility(unknown, NOW).reason,
    "PROVIDER_ON_HOLD",
  );
});

test("rejects unsupported stop signals", () => {
  assert.throws(
    () => applyProviderStopSignal(eligibleProvider(), "retry_anyway"),
    /Unsupported provider stop signal/,
  );
});

test("blocks a trial until a human explicitly approves it", () => {
  const provider = eligibleProvider({
    freeStatus: "TRIAL_ONLY",
    trialEndsAt: "2026-12-04T20:00:00.000Z",
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "TRIAL_NOT_APPROVED",
  );
  assert.equal(
    checkDispatchEligibility({ ...provider, trialApproved: true }, NOW).allowed,
    true,
  );
});

test("blocks restricted free tiers until restrictions are acknowledged", () => {
  const provider = eligibleProvider({ freeStatus: "FREE_WITH_RESTRICTIONS" });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "RESTRICTIONS_NOT_ACKNOWLEDGED",
  );
  assert.equal(
    checkDispatchEligibility({
      ...provider,
      restrictionsAcknowledged: true,
    }, NOW).allowed,
    true,
  );
});

test("blocks provider when official pricing, quota or billing evidence expires", () => {
  const provider = eligibleProvider({
    registryEvidenceValidUntil: "2026-12-04T18:59:59.000Z",
  });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "OFFICIAL_EVIDENCE_EXPIRED",
  );
});

test("blocks provider if the registry has not verified official evidence", () => {
  const provider = eligibleProvider({ officialEvidenceVerified: false });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "OFFICIAL_EVIDENCE_UNVERIFIED",
  );
});


test("blocks every provider until a human explicitly approves it", () => {
  const provider = eligibleProvider({ humanApproved: false });
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "HUMAN_APPROVAL_REQUIRED",
  );
  assert.equal(
    checkDispatchEligibility(eligibleProvider(), NOW).allowed,
    true,
  );
});

test("blocks when human approval is missing rather than treating it as implicit", () => {
  const provider = eligibleProvider();
  delete provider.humanApproved;
  assert.equal(
    checkDispatchEligibility(provider, NOW).reason,
    "HUMAN_APPROVAL_REQUIRED",
  );
});

test("allows a fresh micro-neuron quota using resource units rather than token counts", () => {
  const provider = eligibleProvider({
    quota: {
      ...eligibleProvider().quota,
      quotaUnit: "micro_neurons",
      remainingUnits: 9_997_000_000,
      remainingTokens: 0,
    },
  });
  assert.equal(checkDispatchEligibility(provider, NOW).allowed, true);
});

test("fails closed when a micro-neuron snapshot omits its resource-unit balance", () => {
  const provider = eligibleProvider({
    quota: {
      ...eligibleProvider().quota,
      quotaUnit: "micro_neurons",
      remainingTokens: 5000,
    },
  });
  assert.equal(checkDispatchEligibility(provider, NOW).reason, "QUOTA_REMAINING_UNKNOWN");
});

test("rejects unknown quota units instead of assuming tokens", () => {
  const provider = eligibleProvider({
    quota: {
      ...eligibleProvider().quota,
      quotaUnit: "credits",
      remainingUnits: 100,
    },
  });
  assert.equal(checkDispatchEligibility(provider, NOW).reason, "QUOTA_UNIT_UNKNOWN");
});
