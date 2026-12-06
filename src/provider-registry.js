const STATUSES = new Set([
  "VERIFIED_FREE",
  "FREE_WITH_RESTRICTIONS",
  "TRIAL_ONLY",
  "CARD_REQUIRED",
  "BILLING_RISK",
  "RETIRED",
]);

const ACTIVE_STATUSES = new Set([
  "VERIFIED_FREE",
  "FREE_WITH_RESTRICTIONS",
  "TRIAL_ONLY",
]);

const REQUIRED_EVIDENCE_KINDS = new Set(["pricing", "quota", "billing", "privacy_no_training", "privacy_no_product_improvement", "privacy_zero_retention"]);

function timestamp(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isSafeBilling(billing) {
  return Boolean(
    billing &&
    billing.verification === "no_paid_path_confirmed" &&
    billing.paidPathEnabled === false &&
    billing.autoRechargeEnabled === false &&
    billing.cardRequired === false &&
    billing.cardPresent === false
  );
}

function hasFreshOfficialEvidence(provider, now) {
  if (!Array.isArray(provider.officialEvidence)) return false;

  const seen = new Set();
  for (const evidence of provider.officialEvidence) {
    if (
      !evidence ||
      evidence.officialSource !== true ||
      typeof evidence.kind !== "string" ||
      typeof evidence.url !== "string" ||
      !evidence.url.startsWith("https://")
    ) continue;

    const checkedAt = timestamp(evidence.checkedAt);
    const validUntil = timestamp(evidence.validUntil);
    if (checkedAt === null || validUntil === null) continue;
    if (checkedAt > now || validUntil <= now || validUntil <= checkedAt) continue;
    seen.add(evidence.kind);
  }

  return [...REQUIRED_EVIDENCE_KINDS].every((kind) => seen.has(kind));
}

/**
 * Compute the effective status at dispatch time.
 * Any missing, expired, or unsafe evidence quarantines an otherwise-active
 * provider as BILLING_RISK. This function never upgrades a provider's status.
 */
export function getEffectiveProviderStatus(provider, now = Date.now()) {
  if (!provider || typeof provider !== "object") return "BILLING_RISK";
  if (!STATUSES.has(provider.status)) return "BILLING_RISK";
  if (!ACTIVE_STATUSES.has(provider.status)) return provider.status;

  if (provider.humanApproved !== true) return "BILLING_RISK";
  if (!isSafeBilling(provider.billing)) return "BILLING_RISK";
  if (!hasFreshOfficialEvidence(provider, now)) return "BILLING_RISK";

  if (
    provider.status === "FREE_WITH_RESTRICTIONS" &&
    provider.restrictionsAcknowledged !== true
  ) return "BILLING_RISK";

  if (provider.status === "TRIAL_ONLY") {
    const endsAt = timestamp(provider.trialEndsAt);
    if (provider.trialApproved !== true || endsAt === null || endsAt <= now) {
      return "BILLING_RISK";
    }
  }

  return provider.status;
}

function findSecretLikeKeys(value, path = "$", findings = []) {
  if (!value || typeof value !== "object") return findings;
  for (const [key, child] of Object.entries(value)) {
    if (/^(api[_-]?key|secret|authorization|access[_-]?token|client[_-]?secret)$/i.test(key)) {
      findings.push(path + "." + key);
    } else {
      findSecretLikeKeys(child, path + "." + key, findings);
    }
  }
  return findings;
}

export function validateProviderRegistry(registry, now = Date.now()) {
  const errors = [];
  const warnings = [];

  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    return { valid: false, errors: ["REGISTRY_MUST_BE_OBJECT"], warnings };
  }

  const policy = registry.policy;
  const emergencyPrivacyFallback = policy?.emergencyPrivacyFallback;
  if (emergencyPrivacyFallback !== undefined && (
    emergencyPrivacyFallback.enabled !== true ||
    emergencyPrivacyFallback.providerId !== "groq" ||
    emergencyPrivacyFallback.searchSubprocessor !== "Exa" ||
    emergencyPrivacyFallback.purpose !== "public_web_search_only" ||
    emergencyPrivacyFallback.allowedDataClassification !== "PUBLIC_SEARCH_QUERY" ||
    emergencyPrivacyFallback.maxQueryCharacters !== 512 ||
    emergencyPrivacyFallback.allowPublicQueryDisclosureToSearchSubprocessor !== true ||
    emergencyPrivacyFallback.allowPotentialRetentionOrProductImprovementUseIfApplicable !== true ||
    emergencyPrivacyFallback.subprocessorDataUseTermsForGroqIntegration !== "not_independently_verified" ||
    emergencyPrivacyFallback.sendFullPrompt !== false ||
    emergencyPrivacyFallback.sendPersonalData !== false ||
    emergencyPrivacyFallback.sendSensitiveData !== false ||
    emergencyPrivacyFallback.sendConfidentialData !== false ||
    emergencyPrivacyFallback.sendCredentialsOrSecrets !== false ||
    emergencyPrivacyFallback.requireGroqZeroDataRetention !== true ||
    emergencyPrivacyFallback.requireNoPaidPath !== true ||
    emergencyPrivacyFallback.requireNoCard !== true ||
    emergencyPrivacyFallback.requireFreshQuotaEvidence !== true ||
    emergencyPrivacyFallback.requireHumanApproval !== true ||
    emergencyPrivacyFallback.onlyWhenNoFullyCompliantSearchProviderExists !== true
  )) {
    errors.push("EMERGENCY_PRIVACY_FALLBACK_SCOPE_INVALID");
  }

  if (
    !policy ||
    policy.freeOnly !== true ||
    policy.paidFallbackAllowed !== false ||
    policy.autoRechargeAllowed !== false ||
    policy.cardAllowed !== false ||
    policy.unknownDefaultsTo !== "BILLING_RISK" ||
    policy.requireOfficialEvidence !== true ||
    policy.requireNoTraining !== true ||
    policy.requireNoProductImprovementUse !== true ||
    policy.requireZeroDataRetention !== true ||
    policy.requireHumanApprovalForActivation !== true ||
    policy.failClosed !== true
  ) {
    errors.push("FREE_ONLY_POLICY_MUST_FAIL_CLOSED");
  }

  if (!Array.isArray(registry.providers)) errors.push("PROVIDERS_MUST_BE_ARRAY");
  if (!Array.isArray(registry.discoveryQueue)) errors.push("DISCOVERY_QUEUE_MUST_BE_ARRAY");

  const providers = Array.isArray(registry.providers) ? registry.providers : [];
  const discoveries = Array.isArray(registry.discoveryQueue) ? registry.discoveryQueue : [];
  const ids = new Set();

  for (const [collectionName, entries] of [
    ["providers", providers],
    ["discoveryQueue", discoveries],
  ]) {
    entries.forEach((entry, index) => {
      const prefix = collectionName + "[" + index + "]";
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        errors.push(prefix + ":ENTRY_MUST_BE_OBJECT");
        return;
      }
      if (typeof entry.providerId !== "string" || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(entry.providerId)) {
        errors.push(prefix + ":INVALID_PROVIDER_ID");
      } else if (ids.has(entry.providerId)) {
        errors.push(prefix + ":DUPLICATE_PROVIDER_ID");
      } else {
        ids.add(entry.providerId);
      }
      if (!STATUSES.has(entry.status)) {
        errors.push(prefix + ":INVALID_STATUS");
      }
      const secretKeys = findSecretLikeKeys(entry, prefix);
      if (secretKeys.length > 0) errors.push(...secretKeys.map((key) => "SECRET_FIELD_FORBIDDEN:" + key));

      if (collectionName === "discoveryQueue" && entry.status !== "BILLING_RISK") {
        errors.push(prefix + ":DISCOVERED_PROVIDER_MUST_START_QUARANTINED");
      }
    });
  }

  providers.forEach((provider, index) => {
    if (!provider || !ACTIVE_STATUSES.has(provider.status)) return;
    const effective = getEffectiveProviderStatus(provider, now);
    if (effective !== provider.status) {
      errors.push("providers[" + index + "]:ACTIVE_PROVIDER_NOT_FULLY_VERIFIED");
    }
    if (
      !provider.quotaPolicy ||
      !Number.isSafeInteger(provider.quotaPolicy.maxRequests) ||
      provider.quotaPolicy.maxRequests <= 0 ||
      !Number.isSafeInteger(provider.quotaPolicy.maxTokens) ||
      provider.quotaPolicy.maxTokens <= 0 ||
      typeof provider.quotaPolicy.windowIdRule !== "string" ||
      provider.quotaPolicy.windowIdRule.length === 0
    ) {
      errors.push("providers[" + index + "]:INVALID_QUOTA_POLICY");
    }
    if (
      !Array.isArray(provider.models) ||
      provider.models.length === 0 ||
      provider.models.some((model) =>
        !model ||
        typeof model.modelId !== "string" ||
        typeof model.familyId !== "string"
      )
    ) {
      errors.push("providers[" + index + "]:MODEL_FAMILY_METADATA_REQUIRED");
    }
  });

  if (discoveries.length === 0 && providers.length === 0) {
    warnings.push("REGISTRY_HAS_NO_PROVIDER_ENTRIES_YET");
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function createDiscoveredProvider({ providerId, displayName, source }) {
  if (
    typeof providerId !== "string" ||
    !/^[a-z0-9][a-z0-9-]{1,62}$/.test(providerId) ||
    typeof displayName !== "string" ||
    displayName.trim() === ""
  ) {
    throw new TypeError("A valid providerId and displayName are required.");
  }

  const discoverySources = [];
  if (source && typeof source.url === "string" && source.url.startsWith("https://")) {
    discoverySources.push({
      url: source.url,
      discoveredAt: new Date().toISOString(),
      proofOfFreeAccess: false,
    });
  }

  return {
    providerId,
    displayName: displayName.trim(),
    status: "BILLING_RISK",
    reason: "Newly discovered; official free-tier, quota and billing verification required.",
    discoverySources,
    officialEvidence: [],
    humanApproved: false,
  };
}


/**
 * Build the strictly-shaped dispatch snapshot consumed by the gateway guard.
 * Quota data must be freshly obtained by the server's quota monitor.
 */
export function buildProviderDispatchSnapshot(provider, quota, now = Date.now()) {
  const effectiveStatus = getEffectiveProviderStatus(provider, now);
  const evidenceDates = Array.isArray(provider?.officialEvidence)
    ? provider.officialEvidence
      .filter((item) => item && item.officialSource === true)
      .map((item) => timestamp(item.validUntil))
      .filter((value) => value !== null)
    : [];
  const registryEvidenceValidUntil = evidenceDates.length > 0
    ? new Date(Math.min(...evidenceDates)).toISOString()
    : null;

  return {
    providerId: provider?.providerId ?? null,
    enabled: ACTIVE_STATUSES.has(effectiveStatus) && provider?.enabled === true,
    freeStatus: effectiveStatus,
    freeOnlyPolicyEnabled: true,
    officialEvidenceVerified:
      ACTIVE_STATUSES.has(effectiveStatus) && registryEvidenceValidUntil !== null,
    registryEvidenceValidUntil,
    humanApproved: provider?.humanApproved === true,
    trialApproved: provider?.trialApproved === true,
    trialEndsAt: provider?.trialEndsAt ?? null,
    restrictionsAcknowledged: provider?.restrictionsAcknowledged === true,
    dispatchHold: provider?.dispatchHold === true,
    billing: provider?.billing ?? null,
    quota: quota ?? null,
  };
}
