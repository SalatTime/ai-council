import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createDiscoveredProvider,
  getEffectiveProviderStatus,
  validateProviderRegistry,
} from "../src/provider-registry.js";

const NOW = Date.parse("2026-12-04T20:00:00.000Z");

function validProvider(overrides = {}) {
  return {
    providerId: "example-ai",
    displayName: "Example AI",
    status: "VERIFIED_FREE",
    humanApproved: true,
    billing: {
      verification: "no_paid_path_confirmed",
      paidPathEnabled: false,
      autoRechargeEnabled: false,
      cardRequired: false,
      cardPresent: false,
    },
    officialEvidence: ["pricing", "quota", "billing", "privacy_no_training", "privacy_no_product_improvement", "privacy_zero_retention"].map((kind) => ({
      kind,
      url: "https://provider.example/" + kind,
      officialSource: true,
      checkedAt: "2026-12-04T19:00:00.000Z",
      validUntil: "2026-12-11T19:00:00.000Z",
    })),
    quotaPolicy: {
      maxRequests: 100,
      maxTokens: 100000,
      windowIdRule: "provider-reset-window",
    },
    models: [{ modelId: "example-model", familyId: "example-family" }],
    ...overrides,
  };
}

test("current project registry is structurally valid and fail-closed", async () => {
  const raw = await readFile(new URL("../registry/providers.json", import.meta.url), "utf8");
  const registry = JSON.parse(raw);
  const result = validateProviderRegistry(registry, NOW);
  assert.equal(result.valid, true, result.errors.join(", "));
  assert.equal(registry.policy.unknownDefaultsTo, "BILLING_RISK");
  assert.ok(registry.discoveryQueue.every((provider) => provider.status === "BILLING_RISK"));
  const cloudflare = registry.discoveryQueue.find((provider) => provider.providerId === "cloudflare-workers-ai");
  assert.match(cloudflare.reason, /account plan, payment method, paid-path\/auto-recharge flags, and remaining Neurons are NOT verified/i);
  assert.doesNotMatch(cloudflare.reason, /confirmed active with no payment method/i);
  assert.equal(cloudflare.officialEvidence.length, 0);
  assert.ok(cloudflare.discoverySources.every((source) =>
    source.url.startsWith("https://developers.cloudflare.com/") &&
    source.proofOfFreeAccess === false
  ));
  const groq = registry.discoveryQueue.find((provider) => provider.providerId === "groq");
  const exception = registry.policy.emergencyPrivacyFallback;
  assert.equal(exception.enabled, true);
  assert.equal(exception.allowedDataClassification, "PUBLIC_SEARCH_QUERY");
  assert.equal(exception.searchSubprocessor, "Exa");
  assert.equal(exception.allowPublicQueryDisclosureToSearchSubprocessor, true);
  assert.equal(exception.allowPotentialRetentionOrProductImprovementUseIfApplicable, true);
  assert.equal(exception.subprocessorDataUseTermsForGroqIntegration, "not_independently_verified");
  assert.equal(exception.sendFullPrompt, false);
  assert.equal(exception.sendPersonalData, false);
  assert.equal(exception.sendSensitiveData, false);
  assert.equal(exception.sendConfidentialData, false);
  assert.equal(exception.sendCredentialsOrSecrets, false);
  assert.equal(exception.requireGroqZeroDataRetention, true);
  assert.match(groq.reason, /only a minimized PUBLIC_SEARCH_QUERY/i);
  assert.match(groq.reason, /Groq's applicable Exa processor terms are not public\/verified/i);
});

test("new discovery candidates are quarantined and GitHub discovery is not proof", () => {
  const provider = createDiscoveredProvider({
    providerId: "new-provider",
    displayName: "New Provider",
    source: { url: "https://github.com/example/free-list" },
  });
  assert.equal(provider.status, "BILLING_RISK");
  assert.equal(provider.discoverySources[0].proofOfFreeAccess, false);
  assert.equal(getEffectiveProviderStatus(provider, NOW), "BILLING_RISK");
});

test("fully evidenced and human-approved free provider keeps its verified status", () => {
  assert.equal(
    getEffectiveProviderStatus(validProvider(), NOW),
    "VERIFIED_FREE",
  );
});

test("expired official evidence demotes active provider to billing risk", () => {
  const provider = validProvider({
    officialEvidence: validProvider().officialEvidence.map((item) => ({
      ...item,
      validUntil: "2026-12-04T19:59:59.000Z",
    })),
  });
  assert.equal(getEffectiveProviderStatus(provider, NOW), "BILLING_RISK");
  const registry = {
    policy: {
      freeOnly: true,
      paidFallbackAllowed: false,
      autoRechargeAllowed: false,
      cardAllowed: false,
      unknownDefaultsTo: "BILLING_RISK",
      requireOfficialEvidence: true,
      requireNoTraining: true,
      requireNoProductImprovementUse: true,
      requireZeroDataRetention: true,
      requireHumanApprovalForActivation: true,
      failClosed: true,
    },
    providers: [provider],
    discoveryQueue: [],
  };
  assert.equal(validateProviderRegistry(registry, NOW).valid, false);
});

test("unverified billing and auto-recharge keep provider quarantined", () => {
  assert.equal(
    getEffectiveProviderStatus(validProvider({
      billing: { ...validProvider().billing, autoRechargeEnabled: true },
    }), NOW),
    "BILLING_RISK",
  );
});

test("trials require explicit permission and a future expiry", () => {
  const trial = validProvider({
    status: "TRIAL_ONLY",
    trialApproved: false,
    trialEndsAt: "2026-12-05T20:00:00.000Z",
  });
  assert.equal(getEffectiveProviderStatus(trial, NOW), "BILLING_RISK");
  assert.equal(
    getEffectiveProviderStatus({ ...trial, trialApproved: true }, NOW),
    "TRIAL_ONLY",
  );
  assert.equal(
    getEffectiveProviderStatus({
      ...trial,
      trialApproved: true,
      trialEndsAt: "2026-12-04T19:59:59.000Z",
    }, NOW),
    "BILLING_RISK",
  );
});

test("restricted free plans require explicit acknowledgement", () => {
  const restricted = validProvider({
    status: "FREE_WITH_RESTRICTIONS",
    restrictionsAcknowledged: false,
  });
  assert.equal(getEffectiveProviderStatus(restricted, NOW), "BILLING_RISK");
  assert.equal(
    getEffectiveProviderStatus({
      ...restricted,
      restrictionsAcknowledged: true,
    }, NOW),
    "FREE_WITH_RESTRICTIONS",
  );
});

test("active registry providers require quota and model-family metadata", () => {
  const result = validateProviderRegistry({
    policy: {
      freeOnly: true,
      paidFallbackAllowed: false,
      autoRechargeAllowed: false,
      cardAllowed: false,
      unknownDefaultsTo: "BILLING_RISK",
      requireOfficialEvidence: true,
      requireNoTraining: true,
      requireNoProductImprovementUse: true,
      requireZeroDataRetention: true,
      requireHumanApprovalForActivation: true,
      failClosed: true,
    },
    providers: [validProvider({ quotaPolicy: undefined })],
    discoveryQueue: [],
  }, NOW);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("providers[0]:INVALID_QUOTA_POLICY"));
});

test("registry refuses secret-like fields", () => {
  const provider = createDiscoveredProvider({
    providerId: "secret-test",
    displayName: "Secret Test",
  });
  provider.apiKey = "must-never-be-stored";
  const result = validateProviderRegistry({
    policy: {
      freeOnly: true,
      paidFallbackAllowed: false,
      autoRechargeAllowed: false,
      cardAllowed: false,
      unknownDefaultsTo: "BILLING_RISK",
      requireOfficialEvidence: true,
      requireNoTraining: true,
      requireNoProductImprovementUse: true,
      requireZeroDataRetention: true,
      requireHumanApprovalForActivation: true,
      failClosed: true,
    },
    providers: [],
    discoveryQueue: [provider],
  }, NOW);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.startsWith("SECRET_FIELD_FORBIDDEN:")));
});

test("builds an evidence-backed dispatch snapshot with the shortest evidence expiry", async () => {
  const { buildProviderDispatchSnapshot } = await import("../src/provider-registry.js");
  const provider = validProvider({ enabled: true });
  const snapshot = buildProviderDispatchSnapshot(provider, {
    state: "available",
    evidenceSource: "provider_dashboard",
    checkedAt: "2026-12-04T19:30:00.000Z",
    validUntil: "2026-12-04T20:30:00.000Z",
    remainingRequests: 5,
    remainingTokens: 1000,
  }, NOW);
  assert.equal(snapshot.officialEvidenceVerified, true);
  assert.equal(snapshot.freeStatus, "VERIFIED_FREE");
  assert.equal(snapshot.registryEvidenceValidUntil, "2026-12-11T19:00:00.000Z");
  assert.equal(snapshot.enabled, true);
});


test("each privacy guarantee is independently mandatory for active providers", () => {
  const requiredPrivacyKinds = [
    "privacy_no_training",
    "privacy_no_product_improvement",
    "privacy_zero_retention",
  ];

  for (const missingKind of requiredPrivacyKinds) {
    const provider = validProvider({
      officialEvidence: validProvider().officialEvidence.filter(
        (item) => item.kind !== missingKind,
      ),
    });
    assert.equal(
      getEffectiveProviderStatus(provider, NOW),
      "BILLING_RISK",
      missingKind + " evidence must be required",
    );
  }
});

test("privacy evidence must be official and fresh", () => {
  for (const mutate of [
    (item) => ({ ...item, officialSource: false }),
    (item) => ({ ...item, validUntil: "2026-12-04T19:59:59.000Z" }),
    (item) => ({ ...item, checkedAt: "2026-12-04T20:01:00.000Z" }),
  ]) {
    const provider = validProvider({
      officialEvidence: validProvider().officialEvidence.map((item) =>
        item.kind === "privacy_zero_retention" ? mutate(item) : item,
      ),
    });
    assert.equal(getEffectiveProviderStatus(provider, NOW), "BILLING_RISK");
  }
});

test("registry policy cannot weaken any privacy requirement", () => {
  const basePolicy = {
    freeOnly: true,
    paidFallbackAllowed: false,
    autoRechargeAllowed: false,
    cardAllowed: false,
    unknownDefaultsTo: "BILLING_RISK",
    requireOfficialEvidence: true,
    requireNoTraining: true,
    requireNoProductImprovementUse: true,
    requireZeroDataRetention: true,
    requireHumanApprovalForActivation: true,
    failClosed: true,
  };

  for (const key of [
    "requireNoTraining",
    "requireNoProductImprovementUse",
    "requireZeroDataRetention",
  ]) {
    const policy = { ...basePolicy, [key]: false };
    const result = validateProviderRegistry({
      policy,
      providers: [],
      discoveryQueue: [],
    }, NOW);
    assert.equal(result.valid, false, key + " cannot be disabled");
    assert.ok(result.errors.includes("FREE_ONLY_POLICY_MUST_FAIL_CLOSED"));
  }
});


test("registry rejects a broadened emergency search privacy exception", async () => {
  const raw = await readFile(new URL("../registry/providers.json", import.meta.url), "utf8");
  const registry = JSON.parse(raw);
  registry.policy.emergencyPrivacyFallback.sendFullPrompt = true;
  const result = validateProviderRegistry(registry, NOW);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("EMERGENCY_PRIVACY_FALLBACK_SCOPE_INVALID"));
});
