/**
 * Declarative setup reference for the isolated Appwrite Free pilot.
 * This file does not create or mutate remote resources.
 */
export const APPWRITE_PILOT_TABLES = Object.freeze({
  jobs: "jobs",
  idempotency: "idempotency",
  quotaWindows: "quota_windows",
  reservations: "reservations",
  providerControls: "provider_controls",
  providerLocks: "provider_locks",
});

const column = (key, type, size, required = true) => Object.freeze({
  key,
  type,
  ...(size === undefined ? {} : { size }),
  required,
});

export const APPWRITE_PILOT_SCHEMA = Object.freeze([
  Object.freeze({
    id: "jobs",
    rowSecurity: true,
    permissions: [],
    columns: Object.freeze([
      column("ownerId", "varchar", 128),
      column("status", "varchar", 32),
      column("prompt", "text", 4000),
      column("confirmedPublic", "boolean"),
      column("cancelRequested", "boolean"),
      column("version", "integer"),
      column("createdAt", "datetime"),
      column("updatedAt", "datetime"),
      column("progressJson", "longtext", undefined, false),
      column("resultJson", "longtext", undefined, false),
      column("publicError", "varchar", 128, false),
    ]),
    indexes: Object.freeze([
      { key: "jobs_owner_created", type: "key", attributes: ["ownerId", "createdAt"] },
      { key: "jobs_status_created", type: "key", attributes: ["status", "createdAt"] },
    ]),
  }),
  Object.freeze({
    id: "idempotency",
    rowSecurity: true,
    permissions: [],
    columns: Object.freeze([
      column("ownerId", "varchar", 128),
      column("jobId", "varchar", 36),
      column("createdAt", "datetime"),
    ]),
    indexes: Object.freeze([
      { key: "idempotency_owner", type: "key", attributes: ["ownerId"] },
    ]),
  }),
  Object.freeze({
    id: "quota_windows",
    rowSecurity: true,
    permissions: [],
    columns: Object.freeze([
      column("providerId", "varchar", 36),
      column("windowId", "varchar", 128),
      column("quotaState", "varchar", 32),
      column("quotaUnit", "varchar", 24),
      column("evidenceSource", "varchar", 64),
      column("evidenceCheckedAtMs", "bigint"),
      column("evidenceValidUntilMs", "bigint"),
      column("windowStartsAtMs", "bigint"),
      column("windowEndsAtMs", "bigint"),
      column("requestLimit", "bigint"),
      column("unitLimit", "bigint"),
      column("allocatedRequests", "bigint"),
      column("allocatedUnits", "bigint"),
      column("lastReservationCheckId", "varchar", 36, false),
    ]),
    indexes: Object.freeze([
      { key: "quota_windows_provider", type: "key", attributes: ["providerId", "windowId"] },
    ]),
  }),
  Object.freeze({
    id: "reservations",
    rowSecurity: true,
    permissions: [],
    columns: Object.freeze([
      column("providerId", "varchar", 36),
      column("windowId", "varchar", 128),
      column("quotaWindowId", "varchar", 36),
      column("estimatedTokens", "bigint"),
      column("estimatedUnits", "bigint"),
      column("quotaUnit", "varchar", 24),
      column("inputUnitsPerToken", "bigint"),
      column("outputUnitsPerToken", "bigint"),
      column("modelId", "varchar", 256),
      column("familyId", "varchar", 128),
      column("status", "varchar", 24),
      column("dispatchStartedAtMs", "bigint", undefined, false),
      column("actualTokens", "bigint", undefined, false),
      column("actualUnits", "bigint", undefined, false),
      column("inputTokens", "bigint", undefined, false),
      column("outputTokens", "bigint", undefined, false),
      column("createdAtMs", "bigint"),
      column("settledAtMs", "bigint", undefined, false),
      column("terminalReason", "varchar", 64, false),
      column("version", "integer"),
    ]),
    indexes: Object.freeze([
      { key: "reservations_status_created", type: "key", attributes: ["status", "createdAtMs"] },
      { key: "reservations_provider", type: "key", attributes: ["providerId", "status"] },
    ]),
  }),
  Object.freeze({
    id: "provider_controls",
    rowSecurity: true,
    permissions: [],
    columns: Object.freeze([
      column("enabled", "boolean"),
      column("freeStatus", "varchar", 32),
      column("billingVerified", "boolean"),
      column("officialEvidenceVerified", "boolean"),
      column("registryEvidenceValidUntilMs", "bigint"),
      column("humanApproved", "boolean"),
      column("trialApproved", "boolean"),
      column("trialEndsAtMs", "bigint", undefined, false),
      column("restrictionsAcknowledged", "boolean"),
      column("paidPathEnabled", "boolean"),
      column("autoRechargeEnabled", "boolean"),
      column("cardRequired", "boolean"),
      column("cardPresent", "boolean"),
      column("dispatchHold", "boolean"),
      column("dispatchEpoch", "bigint"),
      column("lastReservationCheckId", "varchar", 36, false),
      column("lastDispatchCheckId", "varchar", 36, false),
      column("holdReason", "varchar", 128, false),
      column("holdUpdatedAtMs", "bigint", undefined, false),
    ]),
    indexes: Object.freeze([
      { key: "provider_controls_enabled", type: "key", attributes: ["enabled", "dispatchHold"] },
    ]),
  }),
  Object.freeze({
    id: "provider_locks",
    rowSecurity: true,
    permissions: [],
    columns: Object.freeze([
      column("providerId", "varchar", 36),
      column("reservationId", "varchar", 36),
      column("createdAtMs", "bigint"),
      column("status", "varchar", 24),
      column("releaseAllowed", "integer"),
      column("dispatchAllowed", "integer"),
      column("settleAllowed", "integer"),
    ]),
    indexes: Object.freeze([
      { key: "provider_locks_reservation", type: "key", attributes: ["reservationId"] },
    ]),
  }),
]);

export const APPWRITE_PILOT_TABLE_IDS = Object.freeze(
  Object.fromEntries(APPWRITE_PILOT_SCHEMA.map((table) => [table.id, table.id])),
);
