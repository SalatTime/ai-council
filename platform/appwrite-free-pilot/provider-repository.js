import { createCouncilGateway } from "../../src/free-only-gateway.js";
import { createCouncilOrchestrator } from "../../src/council-orchestrator.js";
import { createDisabledAdapters } from "../../src/provider-adapters.js";
import { AppwriteTablesStore } from "./tables-store.js";

const VALID_ROLES = new Set(["analysis", "critique", "alternative", "answer", "search"]);
const VALID_EVIDENCE = new Set([
  "provider_api",
  "provider_dashboard",
  "documented_limit_with_local_counter",
]);
const VALID_AUTH_MODES = new Set(["api_key", "cloudflare_ai_binding"]);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

function query(method, column, values = undefined) {
  return JSON.stringify({
    method,
    ...(column === undefined ? {} : { column }),
    ...(values === undefined ? {} : { values }),
  });
}

const q = Object.freeze({
  equal: (column, value) => query("equal", column, Array.isArray(value) ? value : [value]),
  lessThanEqual: (column, value) => query("lessThanEqual", column, [value]),
  greaterThan: (column, value) => query("greaterThan", column, [value]),
  limit: (value) => query("limit", undefined, [value]),
  orderAsc: (column) => query("orderAsc", column),
});

function safeInt(value, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum;
}

function iso(value) {
  return safeInt(value, 1) ? new Date(value).toISOString() : null;
}

function isProviderEligible(provider, now) {
  if (!provider ||
      provider.enabled !== true ||
      provider.dispatchHold !== false ||
      provider.humanApproved !== true ||
      !["VERIFIED_FREE", "FREE_WITH_RESTRICTIONS", "TRIAL_ONLY"].includes(provider.freeStatus) ||
      provider.billingVerified !== true ||
      provider.officialEvidenceVerified !== true ||
      provider.paidPathEnabled !== false ||
      provider.autoRechargeEnabled !== false ||
      provider.cardRequired !== false ||
      provider.cardPresent !== false ||
      !safeInt(provider.registryEvidenceValidUntilMs, 1) ||
      provider.registryEvidenceValidUntilMs <= now) return false;

  if (provider.freeStatus === "FREE_WITH_RESTRICTIONS" &&
      provider.restrictionsAcknowledged !== true) return false;

  if (provider.freeStatus === "TRIAL_ONLY" &&
      (provider.trialApproved !== true ||
       !safeInt(provider.trialEndsAtMs, 1) ||
       provider.trialEndsAtMs <= now)) return false;

  return true;
}

function isQuotaEligible(quota, now, quotaUnit) {
  return Boolean(quota &&
    quota.quotaState === "available" &&
    quota.quotaUnit === quotaUnit &&
    VALID_EVIDENCE.has(quota.evidenceSource) &&
    safeInt(quota.evidenceCheckedAtMs) &&
    safeInt(quota.evidenceValidUntilMs, 1) &&
    quota.evidenceCheckedAtMs <= now &&
    quota.evidenceValidUntilMs > now &&
    safeInt(quota.windowStartsAtMs) &&
    safeInt(quota.windowEndsAtMs, 1) &&
    quota.windowStartsAtMs <= now &&
    quota.windowEndsAtMs > now &&
    safeInt(quota.requestLimit, 1) &&
    safeInt(quota.unitLimit, 1) &&
    safeInt(quota.allocatedRequests) &&
    safeInt(quota.allocatedUnits) &&
    quota.allocatedRequests < quota.requestLimit &&
    quota.allocatedUnits < quota.unitLimit);
}

function snapshot(provider, quota) {
  const quotaUnit = quota.quotaUnit;
  const remainingRequests = safeInt(quota.requestLimit) &&
      safeInt(quota.allocatedRequests)
    ? quota.requestLimit - quota.allocatedRequests
    : null;
  const remainingUnits = safeInt(quota.unitLimit) &&
      safeInt(quota.allocatedUnits)
    ? quota.unitLimit - quota.allocatedUnits
    : null;

  return {
    providerId: provider.$id,
    enabled: provider.enabled === true,
    freeStatus: provider.freeStatus,
    freeOnlyPolicyEnabled: true,
    officialEvidenceVerified: provider.officialEvidenceVerified === true,
    registryEvidenceValidUntil: iso(provider.registryEvidenceValidUntilMs),
    humanApproved: provider.humanApproved === true,
    trialApproved: provider.trialApproved === true,
    trialEndsAt: iso(provider.trialEndsAtMs),
    restrictionsAcknowledged: provider.restrictionsAcknowledged === true,
    privacyExceptionAcknowledged: provider.privacyExceptionAcknowledged === true,
    dispatchHold: provider.dispatchHold === true,
    billing: {
      verification: provider.billingVerified === true
        ? "no_paid_path_confirmed"
        : "unknown",
      paidPathEnabled: provider.paidPathEnabled,
      autoRechargeEnabled: provider.autoRechargeEnabled,
      cardRequired: provider.cardRequired,
      cardPresent: provider.cardPresent,
    },
    quota: {
      state: quota.quotaState,
      evidenceSource: quota.evidenceSource,
      checkedAt: iso(quota.evidenceCheckedAtMs),
      validUntil: iso(quota.evidenceValidUntilMs),
      quotaUnit,
      remainingRequests,
      remainingTokens: quotaUnit === "tokens" ? remainingUnits : null,
      remainingUnits,
    },
  };
}

/**
 * Server-only catalog and effective-quota repository.
 * The browser never supplies provider IDs, model IDs, adapters, auth modes,
 * or quota-window IDs.
 */
export class AppwriteProviderRepository {
  constructor({
    tablesDB,
    databaseId,
    tables,
    clock = () => Date.now(),
    maxCatalogRows = 100,
  }) {
    if (!tablesDB || typeof tablesDB.listRows !== "function" ||
        typeof tablesDB.getRow !== "function") {
      throw new TypeError("APPWRITE_PROVIDER_REPOSITORY_TABLESDB_INVALID");
    }
    if (!ID_PATTERN.test(databaseId || "") || !tables ||
        ["providerModels", "providerControls", "quotaWindows", "providerLocks"]
          .some((key) => !ID_PATTERN.test(tables[key] || "")) ||
        typeof clock !== "function" ||
        !safeInt(maxCatalogRows, 1) || maxCatalogRows > 500) {
      throw new TypeError("APPWRITE_PROVIDER_REPOSITORY_CONFIG_INVALID");
    }
    this.db = tablesDB;
    this.databaseId = databaseId;
    this.tables = Object.freeze({ ...tables });
    this.clock = clock;
    this.maxCatalogRows = maxCatalogRows;
  }

  async #get(tableId, rowId) {
    try {
      return await this.db.getRow({
        databaseId: this.databaseId,
        tableId,
        rowId,
      });
    } catch (error) {
      if (Number(error?.code ?? error?.status) === 404) return null;
      throw error;
    }
  }

  async #list(tableId, queries) {
    const result = await this.db.listRows({
      databaseId: this.databaseId,
      tableId,
      queries: [...queries, q.limit(this.maxCatalogRows)],
      total: true,
    });
    if (!result || !Array.isArray(result.rows) ||
        !safeInt(result.total) || result.total > result.rows.length) {
      throw new Error("APPWRITE_PROVIDER_CATALOG_INCOMPLETE");
    }
    return result.rows;
  }

  async getProviderControl(providerId) {
    if (!ID_PATTERN.test(providerId || "")) return null;
    return this.#get(this.tables.providerControls, providerId);
  }

  async resolveQuotaWindowId(providerId, windowId) {
    if (!ID_PATTERN.test(providerId || "") ||
        typeof windowId !== "string" || !windowId || windowId.length > 128) return null;
    const rows = await this.#list(this.tables.quotaWindows, [
      q.equal("providerId", providerId),
      q.equal("windowId", windowId),
    ]);
    return rows.length === 1 && ID_PATTERN.test(rows[0].$id || "")
      ? rows[0].$id
      : null;
  }

  async getSnapshot(providerId, windowId, now = this.clock()) {
    if (!ID_PATTERN.test(providerId || "") ||
        typeof windowId !== "string" || !windowId ||
        !safeInt(now)) return null;
    const [provider, quotas] = await Promise.all([
      this.getProviderControl(providerId),
      this.#list(this.tables.quotaWindows, [
        q.equal("providerId", providerId),
        q.equal("windowId", windowId),
      ]),
    ]);
    if (!provider || quotas.length !== 1) return null;
    return snapshot(provider, quotas[0]);
  }

  async hasActiveProviderLock(providerId) {
    const rows = await this.#list(this.tables.providerLocks, [
      q.equal("providerId", providerId),
    ]);
    return rows.length > 0;
  }

  async selectCandidates({ role, dataClassification, limit = 6, now = this.clock() }) {
    const ordinaryPublicRequest =
      ["analysis", "critique", "alternative", "answer"].includes(role) &&
      dataClassification === "PUBLIC";
    const emergencyPublicSearch =
      role === "search" && dataClassification === "PUBLIC_SEARCH_QUERY";
    if ((!ordinaryPublicRequest && !emergencyPublicSearch) ||
        !VALID_ROLES.has(role) ||
        !safeInt(limit, 1) || limit > 6 ||
        !safeInt(now)) {
      throw new TypeError("APPWRITE_CANDIDATE_SELECTION_INPUT_INVALID");
    }

    const models = await this.#list(this.tables.providerModels, [
      q.equal("enabled", true),
    ]);
    const candidates = [];

    for (const model of models) {
      if (!ID_PATTERN.test(model.providerId || "") ||
          typeof model.modelId !== "string" || !model.modelId ||
          model.modelId.length > 256 ||
          typeof model.familyId !== "string" || !model.familyId ||
          model.familyId.length > 128 ||
          typeof model.adapterId !== "string" ||
          !/^[a-z0-9][a-z0-9-]{1,62}$/.test(model.adapterId) ||
          !VALID_AUTH_MODES.has(model.authMode || "api_key") ||
          typeof model.rolesCsv !== "string" ||
          !model.rolesCsv.split(",").map((item) => item.trim()).includes(role)) continue;

      const privacyMode = model.privacyMode || "standard";
      if (ordinaryPublicRequest) {
        if (model.supportsPublic !== true) continue;
      } else if (!["standard", "emergency_public_query_only"].includes(privacyMode)) {
        continue;
      }

      const quotaUnit = model.quotaUnit || "tokens";
      if (quotaUnit !== "tokens" && quotaUnit !== "micro_neurons") continue;
      const inputUnitsPerToken = model.inputUnitsPerToken ??
        (quotaUnit === "tokens" ? 1 : null);
      const outputUnitsPerToken = model.outputUnitsPerToken ??
        (quotaUnit === "tokens" ? 1 : null);
      if (!safeInt(inputUnitsPerToken, 1) ||
          !safeInt(outputUnitsPerToken, 1) ||
          (quotaUnit === "tokens" &&
            (inputUnitsPerToken !== 1 || outputUnitsPerToken !== 1))) continue;

      const provider = await this.getProviderControl(model.providerId);
      if (!isProviderEligible(provider, now)) continue;
      if (emergencyPublicSearch &&
          privacyMode === "emergency_public_query_only" &&
          provider.privacyExceptionAcknowledged !== true) continue;
      if (await this.hasActiveProviderLock(model.providerId)) continue;

      const quotas = await this.#list(this.tables.quotaWindows, [
        q.equal("providerId", model.providerId),
        q.equal("quotaUnit", quotaUnit),
        q.equal("quotaState", "available"),
        q.lessThanEqual("windowStartsAtMs", now),
        q.greaterThan("windowEndsAtMs", now),
      ]);
      const active = quotas
        .filter((quota) => isQuotaEligible(quota, now, quotaUnit))
        .sort((left, right) =>
          (right.windowStartsAtMs ?? 0) - (left.windowStartsAtMs ?? 0));
      for (const quota of active) {
        candidates.push({
          providerId: model.providerId,
          adapterId: model.adapterId,
          authMode: model.authMode || "api_key",
          privacyMode,
          modelId: model.modelId,
          familyId: model.familyId,
          windowId: quota.windowId,
          quotaWindowId: quota.$id,
          quotaUnit,
          inputUnitsPerToken,
          outputUnitsPerToken,
          priority: safeInt(model.priority) ? model.priority : 0,
        });
      }
    }

    candidates.sort((left, right) =>
      Number(left.privacyMode === "emergency_public_query_only") -
        Number(right.privacyMode === "emergency_public_query_only") ||
      left.priority - right.priority ||
      left.providerId.localeCompare(right.providerId) ||
      left.modelId.localeCompare(right.modelId) ||
      String(left.windowId).localeCompare(String(right.windowId)));

    return candidates.slice(0, limit);
  }
}

export function createAppwriteQuotaLedger({ store, repository }) {
  if (!store || !repository ||
      typeof repository.resolveQuotaWindowId !== "function" ||
      typeof store.reserve !== "function") {
    throw new TypeError("APPWRITE_QUOTA_LEDGER_DEPENDENCIES_INVALID");
  }
  return Object.freeze({
    async reserve(input) {
      const quotaWindowId = await repository.resolveQuotaWindowId(
        input.providerId, input.windowId,
      );
      if (!quotaWindowId) return { ok: false, reason: "QUOTA_NOT_AVAILABLE" };
      return store.reserve({ ...input, quotaWindowId });
    },
    markDispatchStarted: (...args) => store.markDispatchStarted(...args),
    settle: (...args) => store.settle(...args),
    releaseNotSent: (...args) => store.releaseNotSent(...args),
    markUnknown: (...args) => store.markUnknown(...args),
    holdProvider: (...args) => store.holdProvider(...args),
  });
}

export function createAppwriteSecretStore({ repository, environment }) {
  if (!repository || typeof repository.getProviderControl !== "function" ||
      !environment || typeof environment !== "object") {
    throw new TypeError("APPWRITE_SECRET_STORE_DEPENDENCIES_INVALID");
  }
  return Object.freeze({
    async getApiKey(providerId) {
      const provider = await repository.getProviderControl(providerId);
      const bindingName = provider?.secretBindingName;
      if (typeof bindingName !== "string" ||
          !/^[A-Z][A-Z0-9_]{1,55}_(API_KEY|API_TOKEN)$/.test(bindingName)) {
        return null;
      }
      const value = environment[bindingName];
      return typeof value === "string" && value.length >= 8 ? value : null;
    },
  });
}

/**
 * Creates the existing Council Gateway + SSE orchestrator over Appwrite
 * repositories. The default adapter is deliberately disabled; callers must
 * explicitly inject an adapter in isolated tests. Appwrite Function runtime
 * uses this factory without an adapter override and never enables live calls.
 */
export function createAppwriteCouncilEngine({
  tablesDB,
  databaseId,
  tables,
  authenticate,
  environment = {},
  adapters = createDisabledAdapters(),
  clock = () => Date.now(),
  newId = () => crypto.randomUUID(),
  beforeGatewayRequest = null,
}) {
  if (typeof authenticate !== "function" ||
      (beforeGatewayRequest !== null && typeof beforeGatewayRequest !== "function")) {
    throw new TypeError("APPWRITE_COUNCIL_AUTHENTICATOR_REQUIRED");
  }
  const store = new AppwriteTablesStore({
    tablesDB,
    databaseId,
    tables,
    clock,
  });
  const repository = new AppwriteProviderRepository({
    tablesDB,
    databaseId,
    tables,
    clock,
  });
  const quotaLedger = createAppwriteQuotaLedger({ store, repository });
  const secretStore = createAppwriteSecretStore({ repository, environment });
  // These hard-false pilot gates prevent the existing Council gateway from
  // selecting any provider until a separate reviewed activation change exists.
  const liveDispatchEnabled = false;
  const freePlanVerified = false;
  const baseGateway = createCouncilGateway({
    authenticate,
    selectCandidates: (input) =>
      liveDispatchEnabled && freePlanVerified
        ? repository.selectCandidates(input)
        : [],
    getProviderSnapshot: (providerId, windowId) =>
      repository.getSnapshot(providerId, windowId, clock()),
    secretStore,
    adapters,
    quotaLedger,
    estimatePromptTokens: (prompt) =>
      Math.max(1, new TextEncoder().encode(prompt).byteLength + 256),
    newId,
    clock,
  });
  const gateway = async (request) => {
    if (beforeGatewayRequest) await beforeGatewayRequest(request);
    return baseGateway(request);
  };
  const orchestrator = createCouncilOrchestrator({ authenticate, gateway });
  return Object.freeze({
    store,
    repository,
    quotaLedger,
    secretStore,
    gateway,
    orchestrator,
    liveDispatchEnabled,
    freePlanVerified,
  });
}
