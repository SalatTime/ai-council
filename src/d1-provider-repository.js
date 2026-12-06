/**
 * Cloudflare D1 repository for the provider catalog and effective quota state.
 * Client requests never choose a provider, model, family, adapter or quota window.
 */
export class D1ProviderRepository {
  constructor(database) {
    if (!database || typeof database.prepare !== "function") {
      throw new TypeError("A D1-compatible database binding is required.");
    }
    this.database = database;
  }

  async selectCandidates({ role, dataClassification, limit = 6, now = Date.now() }) {
    const ordinaryPublicRequest =
      ["analysis", "critique", "alternative", "answer"].includes(role) &&
      dataClassification === "PUBLIC";
    const emergencyPublicSearch =
      role === "search" && dataClassification === "PUBLIC_SEARCH_QUERY";
    if (
      (!ordinaryPublicRequest && !emergencyPublicSearch) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 6 ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid candidate selection input.");
    }

    const result = await this.database.prepare(
      `SELECT
         m.provider_id AS providerId,
         m.adapter_id AS adapterId,
         m.auth_mode AS authMode,
         m.privacy_mode AS privacyMode,
         m.model_id AS modelId,
         m.family_id AS familyId,
         q.window_id AS windowId,
         q.quota_unit AS quotaUnit,
         m.input_units_per_token AS inputUnitsPerToken,
         m.output_units_per_token AS outputUnitsPerToken,
         m.priority AS priority
       FROM provider_models m
       JOIN provider_controls p ON p.provider_id = m.provider_id
       JOIN provider_quota_windows q ON q.provider_id = m.provider_id
       WHERE m.enabled = 1
         AND (
           (? = 'PUBLIC' AND m.supports_public = 1)
           OR (
             ? = 'PUBLIC_SEARCH_QUERY'
             AND ? = 'search'
             AND (m.privacy_mode = 'standard' OR (m.privacy_mode = 'emergency_public_query_only' AND p.privacy_exception_acknowledged = 1))
           )
         )
         AND instr(',' || m.roles_csv || ',', ',' || ? || ',') > 0
         AND p.enabled = 1
         AND p.free_status IN ('VERIFIED_FREE','FREE_WITH_RESTRICTIONS','TRIAL_ONLY')
         AND p.billing_verified = 1
         AND p.official_evidence_verified = 1
         AND p.registry_evidence_valid_until_ms > ?
         AND p.human_approved = 1
         AND p.paid_path_enabled = 0
         AND p.auto_recharge_enabled = 0
         AND p.card_required = 0
         AND p.card_present = 0
         AND p.dispatch_hold = 0
         AND (p.free_status <> 'TRIAL_ONLY'
              OR (p.trial_approved = 1 AND p.trial_ends_at_ms > ?))
         AND (p.free_status <> 'FREE_WITH_RESTRICTIONS'
              OR p.restrictions_acknowledged = 1)
         AND q.quota_state = 'available'
         AND q.evidence_source IN ('provider_api','provider_dashboard','documented_limit_with_local_counter')
         AND q.evidence_checked_at_ms <= ?
         AND q.evidence_valid_until_ms > ?
         AND q.window_starts_at_ms <= ?
         AND q.window_ends_at_ms > ?
         AND q.reserved_requests = 0
         AND NOT EXISTS (
           SELECT 1 FROM quota_reservations pending
           WHERE pending.provider_id = m.provider_id
             AND pending.status = 'reserved'
         )
         AND q.used_requests + q.reserved_requests < q.request_limit
         AND q.quota_unit = m.quota_unit
         AND (m.quota_unit = 'tokens' OR (m.input_units_per_token > 0 AND m.output_units_per_token > 0))
         AND q.used_units + q.reserved_units < q.unit_limit
       ORDER BY CASE WHEN m.privacy_mode = 'emergency_public_query_only' THEN 1 ELSE 0 END ASC, m.priority ASC, m.provider_id ASC, m.model_id ASC
       LIMIT ?`,
    ).bind(dataClassification, dataClassification, role, role, now, now, now, now, now, now, limit).all();

    if (!result || !Array.isArray(result.results)) {
      throw new Error("PROVIDER_CANDIDATE_QUERY_FAILED");
    }

    return result.results.map((row) => ({
      providerId: row.providerId,
      adapterId: row.adapterId,
      authMode: row.authMode || "api_key",
      privacyMode: row.privacyMode || "standard",
      modelId: row.modelId,
      familyId: row.familyId,
      windowId: row.windowId,
      quotaUnit: row.quotaUnit || "tokens",
      inputUnitsPerToken: Number.isSafeInteger(row.inputUnitsPerToken)
        ? row.inputUnitsPerToken
        : (row.quotaUnit || "tokens") === "tokens" ? 1 : null,
      outputUnitsPerToken: Number.isSafeInteger(row.outputUnitsPerToken)
        ? row.outputUnitsPerToken
        : (row.quotaUnit || "tokens") === "tokens" ? 1 : null,
    }));
  }

  async getSnapshot(providerId, windowId, now = Date.now()) {
    if (
      typeof providerId !== "string" ||
      typeof windowId !== "string" ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid provider snapshot lookup.");
    }

    const row = await this.database.prepare(
      `SELECT
         p.provider_id,
         p.free_status,
         p.enabled,
         p.billing_verified,
         p.official_evidence_verified,
         p.registry_evidence_valid_until_ms,
         p.human_approved,
         p.trial_approved,
         p.trial_ends_at_ms,
         p.restrictions_acknowledged,
         p.privacy_exception_acknowledged,
         p.paid_path_enabled,
         p.auto_recharge_enabled,
         p.card_required,
         p.card_present,
         p.dispatch_hold,
         q.quota_state,
         q.evidence_source,
         q.evidence_checked_at_ms,
         q.evidence_valid_until_ms,
         q.request_limit,
         q.token_limit,
         q.used_requests,
         q.used_tokens,
         q.reserved_requests,
         q.reserved_tokens,
         q.quota_unit,
         q.unit_limit,
         q.used_units,
         q.reserved_units
       FROM provider_controls p
       JOIN provider_quota_windows q ON q.provider_id = p.provider_id
       WHERE p.provider_id = ? AND q.window_id = ?`,
    ).bind(providerId, windowId).first();

    if (!row) return null;

    const toIso = (value) =>
      Number.isSafeInteger(value) && value > 0
        ? new Date(value).toISOString()
        : null;

    const remainingRequests =
      Number(row.request_limit) -
      Number(row.used_requests) -
      Number(row.reserved_requests);
    const quotaUnit = row.quota_unit || "tokens";
    const remainingTokens = quotaUnit === "tokens"
      ? Number(row.token_limit) -
        Number(row.used_tokens) -
        Number(row.reserved_tokens)
      : null;
    const remainingUnits =
      Number(row.unit_limit ?? row.token_limit) -
      Number(row.used_units ?? row.used_tokens) -
      Number(row.reserved_units ?? row.reserved_tokens);

    return {
      providerId: row.provider_id,
      enabled: row.enabled === 1,
      freeStatus: row.free_status,
      freeOnlyPolicyEnabled: true,
      officialEvidenceVerified: row.official_evidence_verified === 1,
      registryEvidenceValidUntil: toIso(row.registry_evidence_valid_until_ms),
      humanApproved: row.human_approved === 1,
      trialApproved: row.trial_approved === 1,
      trialEndsAt: toIso(row.trial_ends_at_ms),
      restrictionsAcknowledged: row.restrictions_acknowledged === 1,
      privacyExceptionAcknowledged: row.privacy_exception_acknowledged === 1,
      dispatchHold: row.dispatch_hold === 1,
      billing: {
        verification: row.billing_verified === 1
          ? "no_paid_path_confirmed"
          : "unknown",
        paidPathEnabled: row.paid_path_enabled === 1,
        autoRechargeEnabled: row.auto_recharge_enabled === 1,
        cardRequired: row.card_required === 1,
        cardPresent: row.card_present === 1,
      },
      quota: {
        state: row.quota_state,
        evidenceSource: row.evidence_source,
        checkedAt: toIso(row.evidence_checked_at_ms),
        validUntil: toIso(row.evidence_valid_until_ms),
        quotaUnit,
        remainingRequests,
        remainingTokens,
        remainingUnits,
      },
    };
  }
}

export class D1SecretStore {
  constructor(database, environment) {
    if (!database || typeof database.prepare !== "function" || !environment) {
      throw new TypeError("D1 and Worker environment are required.");
    }
    this.database = database;
    this.environment = environment;
  }

  async getApiKey(providerId) {
    const row = await this.database.prepare(
      "SELECT secret_binding_name FROM provider_controls WHERE provider_id = ?",
    ).bind(providerId).first();

    const bindingName = row?.secret_binding_name;
    if (
      typeof bindingName !== "string" ||
      !/^[A-Z][A-Z0-9_]{1,55}_(API_KEY|API_TOKEN)$/.test(bindingName)
    ) {
      return null;
    }

    const value = this.environment[bindingName];
    return typeof value === "string" && value.length >= 8 ? value : null;
  }
}

export class D1AuditLogger {
  constructor(database, idFactory = () => crypto.randomUUID()) {
    if (!database || typeof database.prepare !== "function") {
      throw new TypeError("A D1-compatible database binding is required.");
    }
    this.database = database;
    this.idFactory = idFactory;
  }

  async record(event) {
    if (
      !event ||
      typeof event.event !== "string" ||
      typeof event.providerId !== "string" ||
      !Number.isSafeInteger(event.at)
    ) {
      throw new TypeError("Invalid audit event.");
    }

    const allowed = new Set([
      "provider_pre_dispatch_failure",
      "provider_unknown_outcome",
      "provider_response_unverified",
      "provider_call_completed",
    ]);
    if (!allowed.has(event.event)) throw new TypeError("Unsupported audit event.");

    await this.database.prepare(
      `INSERT INTO provider_audit_events (
         event_id, event_type, provider_id, model_id, family_id,
         input_tokens, output_tokens, reason, occurred_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      this.idFactory(),
      event.event,
      event.providerId,
      event.modelId ?? null,
      event.familyId ?? null,
      Number.isSafeInteger(event.inputTokens) ? event.inputTokens : null,
      Number.isSafeInteger(event.outputTokens) ? event.outputTokens : null,
      typeof event.reason === "string" ? event.reason : null,
      Math.trunc(event.at),
    ).run();
  }
}
