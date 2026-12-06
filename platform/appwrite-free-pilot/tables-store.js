const APPWRITE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;
const FREE_STATUSES = new Set(["VERIFIED_FREE", "FREE_WITH_RESTRICTIONS", "TRIAL_ONLY"]);
const QUOTA_EVIDENCE = new Set([
  "provider_api",
  "provider_dashboard",
  "documented_limit_with_local_counter",
]);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function validId(value) {
  return typeof value === "string" && APPWRITE_ID.test(value);
}

function safeInteger(value, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum;
}

function isConflict(error) {
  const code = Number(error?.code ?? error?.status);
  return code === 409 || code === 412 ||
    /conflict|already exists|duplicate|unique constraint|maximum.*exceed|limit.*exceed/i
      .test(String(error?.message || error));
}

function appwriteQueries() {
  const column = (value) => {
    if (typeof value !== "string" || !/^\$?[A-Za-z][A-Za-z0-9_$]*$/.test(value)) {
      throw new TypeError("APPWRITE_QUERY_COLUMN_INVALID");
    }
    return value;
  };
  const oneOrMany = (value) => Array.isArray(value) ? value : [value];
  const encode = (method, values, field = undefined) => JSON.stringify({
    method,
    ...(field === undefined ? {} : { column: column(field) }),
    ...(values === undefined ? {} : { values }),
  });
  return Object.freeze({
    // Appwrite TablesDB expects escaped JSON query strings, not the legacy
    // function-call syntax used by older examples and unrelated SDKs.
    equal: (field, value) => encode("equal", oneOrMany(value), field),
    lessThanEqual: (field, value) => encode("lessThanEqual", [value], field),
    greaterThan: (field, value) => encode("greaterThan", [value], field),
    isNull: (field) => encode("isNull", undefined, field),
    limit: (value) => {
      if (!Number.isSafeInteger(value) || value < 1 || value > 5000) {
        throw new TypeError("APPWRITE_QUERY_LIMIT_INVALID");
      }
      return encode("limit", [value]);
    },
    orderAsc: (field) => encode("orderAsc", undefined, field),
  });
}

function parseJsonField(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function jobFromRow(row) {
  if (!row) return null;
  return {
    ...row,
    progress: parseJsonField(row.progressJson),
    result: parseJsonField(row.resultJson),
  };
}

function jobData(row) {
  return {
    ownerId: row.ownerId,
    status: row.status,
    prompt: row.prompt,
    confirmedPublic: row.confirmedPublic === true,
    cancelRequested: row.cancelRequested === true,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    progressJson: row.progress === undefined || row.progress === null
      ? null : JSON.stringify(row.progress),
    resultJson: row.result === undefined || row.result === null
      ? null : JSON.stringify(row.result),
    publicError: row.publicError ?? null,
    workerClaimId: row.workerClaimId ?? null,
    workerLeaseUntilMs: row.workerLeaseUntilMs ?? 0,
  };
}

function patchData(patch) {
  const allowed = new Set([
    "status", "cancelRequested", "updatedAt", "progress", "result", "publicError",
  ]);
  if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
      Object.keys(patch).some((key) => !allowed.has(key))) {
    throw new TypeError("APPWRITE_JOB_PATCH_INVALID");
  }
  const data = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === "progress" || key === "result") {
      data[key === "progress" ? "progressJson" : "resultJson"] =
        value === null ? null : JSON.stringify(value);
    } else {
      data[key] = value;
    }
  }
  return data;
}

async function hashId(prefix, value) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("WEB_CRYPTO_UNAVAILABLE");
  }
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(value));
  const hex = Array.from(new Uint8Array(digest))
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("");
  return prefix + hex.slice(0, 32);
}

function providerEligible(row, now) {
  if (!row || row.enabled !== true || row.dispatchHold !== false ||
      row.humanApproved !== true || !FREE_STATUSES.has(row.freeStatus) ||
      row.billingVerified !== true || row.officialEvidenceVerified !== true ||
      row.paidPathEnabled !== false || row.autoRechargeEnabled !== false ||
      row.cardRequired !== false || row.cardPresent !== false ||
      !safeInteger(row.registryEvidenceValidUntilMs, 1) ||
      row.registryEvidenceValidUntilMs <= now) return false;

  if (row.freeStatus === "FREE_WITH_RESTRICTIONS" &&
      row.restrictionsAcknowledged !== true) return false;

  if (row.freeStatus === "TRIAL_ONLY" &&
      (row.trialApproved !== true ||
       !safeInteger(row.trialEndsAtMs, 1) ||
       row.trialEndsAtMs <= now)) return false;

  return true;
}

function quotaWindowValid(row, now, quotaUnit) {
  return Boolean(row &&
    row.quotaState === "available" &&
    row.quotaUnit === quotaUnit &&
    QUOTA_EVIDENCE.has(row.evidenceSource) &&
    safeInteger(row.evidenceCheckedAtMs) &&
    safeInteger(row.evidenceValidUntilMs, 1) &&
    row.evidenceCheckedAtMs <= now &&
    row.evidenceValidUntilMs > now &&
    safeInteger(row.windowStartsAtMs) &&
    safeInteger(row.windowEndsAtMs, 1) &&
    row.windowStartsAtMs <= now &&
    row.windowEndsAtMs > now &&
    safeInteger(row.requestLimit, 1) &&
    safeInteger(row.unitLimit, 1) &&
    safeInteger(row.allocatedRequests) &&
    safeInteger(row.allocatedUnits) &&
    row.allocatedRequests <= row.requestLimit &&
    row.allocatedUnits <= row.unitLimit);
}

function quotaEligible(row, now, quotaUnit) {
  return quotaWindowValid(row, now, quotaUnit) &&
    row.allocatedRequests < row.requestLimit &&
    row.allocatedUnits < row.unitLimit;
}

function snapshotQueries(q, tableId, rowId, row) {
  const fields = Object.keys(row);
  const queries = [q.equal("$id", rowId)];
  for (const field of fields) {
    if (field.startsWith("$")) continue;
    const value = row[field];
    queries.push(value === null || value === undefined
      ? q.isNull(field)
      : q.equal(field, value));
  }
  return queries;
}

/**
 * Server-side Appwrite TablesDB adapter.
 *
 * Required table configuration:
 * jobs, idempotency, quotaWindows, reservations, providerControls, providerLocks.
 * Job rows must have Row Security enabled. The supplied owner-permission
 * resolver must map the already-authenticated OIDC subject to one Appwrite user
 * and return only that user's read permission. All other tables remain private.
 */
export class AppwriteTablesStore {
  constructor({
    tablesDB,
    databaseId,
    tables,
    clock = () => Date.now(),
    query = appwriteQueries(),
  }) {
    const requiredMethods = [
      "createTransaction", "updateTransaction", "createRow", "getRow",
      "updateRows", "updateRow", "incrementRowColumn", "decrementRowColumn",
      "deleteRow", "listRows",
    ];
    if (!tablesDB || requiredMethods.some((name) =>
      typeof tablesDB[name] !== "function")) {
      throw new TypeError("APPWRITE_TABLESDB_SDK_INCOMPLETE");
    }
    if (!validId(databaseId) || !tables || typeof tables !== "object" ||
        ["jobs", "idempotency", "quotaWindows", "reservations",
          "providerControls", "providerLocks"].some((key) => !validId(tables[key]))) {
      throw new TypeError("APPWRITE_TABLE_CONFIGURATION_INVALID");
    }
    if (typeof clock !== "function") {
      throw new TypeError("APPWRITE_TABLES_STORE_DEPENDENCIES_INVALID");
    }
    this.db = tablesDB;
    this.databaseId = databaseId;
    this.tables = Object.freeze({ ...tables });
    this.clock = clock;
    this.q = query;
  }

  async #transaction(work) {
    const transaction = await this.db.createTransaction();
    const transactionId = transaction?.$id;
    if (!validId(transactionId)) throw new Error("APPWRITE_TRANSACTION_CREATE_FAILED");
    try {
      const result = await work(transactionId);
      await this.db.updateTransaction({ transactionId, commit: true });
      return result;
    } catch (error) {
      try {
        await this.db.updateTransaction({ transactionId, rollback: true });
      } catch {
        // The commit may already have failed or expired. Preserve the original error.
      }
      throw error;
    }
  }

  async #get(tableId, rowId) {
    try {
      return await this.db.getRow({
        databaseId: this.databaseId,
        tableId,
        rowId,
      });
    } catch (error) {
      const code = Number(error?.code ?? error?.status);
      if (code === 404 || /not found/i.test(String(error?.message || error))) return null;
      throw error;
    }
  }

  async #conditionalUpdate(transactionId, tableId, rowId, version, status, data, extra = []) {
    const queries = [
      this.q.equal("$id", rowId),
      this.q.equal("version", version),
    ];
    if (status !== null) queries.push(this.q.equal("status", status));
    queries.push(...extra);
    await this.db.updateRows({
      databaseId: this.databaseId,
      tableId,
      queries,
      data: { ...data, version: version + 1 },
      transactionId,
    });
  }

  async claimJobEvent({ jobId, now = this.clock(), leaseMs = 10 * 60 * 1000 } = {}) {
    if (!validId(jobId) || !safeInteger(now, 1) ||
        !safeInteger(leaseMs, 1) || leaseMs > 15 * 60 * 1000 ||
        !globalThis.crypto?.randomUUID) {
      throw new TypeError("APPWRITE_JOB_EVENT_CLAIM_INPUT_INVALID");
    }
    const current = await this.getJob(jobId);
    if (!current) return { claimed: false, reason: "JOB_NOT_FOUND" };
    if (current.status !== "queued" || current.cancelRequested === true) {
      return { claimed: false, reason: "JOB_NOT_QUEUED" };
    }
    const leaseUntil = current.workerLeaseUntilMs ?? 0;
    if (!safeInteger(leaseUntil) || leaseUntil > now) {
      return { claimed: false, reason: "JOB_ALREADY_CLAIMED" };
    }
    const claimId = "w" + globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 31);
    const nextLease = now + leaseMs;
    if (!safeInteger(nextLease, now + 1)) {
      throw new TypeError("APPWRITE_JOB_EVENT_CLAIM_LEASE_INVALID");
    }

    try {
      await this.#transaction(async (transactionId) => {
        await this.db.updateRows({
          databaseId: this.databaseId,
          tableId: this.tables.jobs,
          queries: [
            this.q.equal("$id", jobId),
            this.q.equal("status", "queued"),
            this.q.equal("cancelRequested", false),
            this.q.equal("version", current.version),
            this.q.lessThanEqual("workerLeaseUntilMs", now),
          ],
          data: {
            workerClaimId: claimId,
            workerLeaseUntilMs: nextLease,
            version: current.version + 1,
          },
          transactionId,
        });
      });
    } catch (error) {
      if (isConflict(error)) return { claimed: false, reason: "JOB_ALREADY_CLAIMED" };
      throw error;
    }

    const updated = await this.getJob(jobId);
    if (!updated || updated.workerClaimId !== claimId ||
        updated.workerLeaseUntilMs !== nextLease ||
        updated.version !== current.version + 1) {
      return { claimed: false, reason: "JOB_ALREADY_CLAIMED" };
    }
    return { claimed: true, claimId, job: updated };
  }

  async createJob(row, { idempotencyKey } = {}) {
    if (!row || !validId(row.$id) || typeof row.ownerId !== "string" ||
        !row.ownerId || typeof row.prompt !== "string" ||
        row.prompt.length < 1 || row.prompt.length > 4000 ||
        row.confirmedPublic !== true) {
      throw new TypeError("APPWRITE_JOB_ROW_INVALID");
    }
    // The OIDC subject is not an Appwrite User ID. Until a secure,
    // separately verified OIDC-to-Appwrite identity bridge exists, keep
    // every job row private and mediate reads through this authenticated API.
    const permissions = [];

    let idempotencyRowId = null;
    if (idempotencyKey !== undefined && idempotencyKey !== null) {
      if (typeof idempotencyKey !== "string" ||
          idempotencyKey.length < 8 || idempotencyKey.length > 128 ||
          !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
        throw new TypeError("APPWRITE_IDEMPOTENCY_KEY_INVALID");
      }
      idempotencyRowId = await hashId("i", row.ownerId + "\u0000" + idempotencyKey);
    }

    try {
      await this.#transaction(async (transactionId) => {
        await this.db.createRow({
          databaseId: this.databaseId,
          tableId: this.tables.jobs,
          rowId: row.$id,
          data: jobData(row),
          permissions,
          transactionId,
        });
        if (idempotencyRowId) {
          await this.db.createRow({
            databaseId: this.databaseId,
            tableId: this.tables.idempotency,
            rowId: idempotencyRowId,
            data: {
              ownerId: row.ownerId,
              jobId: row.$id,
              createdAt: row.createdAt,
            },
            transactionId,
          });
        }
      });
    } catch (error) {
      if (idempotencyRowId && isConflict(error)) throw fail("IDEMPOTENCY_CONFLICT");
      throw error;
    }
    return { ...row };
  }

  async getJob(id) {
    if (!validId(id)) return null;
    return jobFromRow(await this.#get(this.tables.jobs, id));
  }

  async updateJob(id, patch, { expectedVersion } = {}) {
    if (!validId(id) || !safeInteger(expectedVersion, 1)) {
      throw new TypeError("APPWRITE_JOB_VERSION_REQUIRED");
    }
    const rowPatch = patchData(patch);
    const current = await this.#get(this.tables.jobs, id);
    if (!current) throw fail("NOT_FOUND");
    if (current.version !== expectedVersion) throw fail("VERSION_CONFLICT");

    await this.#transaction(async (transactionId) => {
      await this.#conditionalUpdate(
        transactionId,
        this.tables.jobs,
        id,
        expectedVersion,
        null,
        rowPatch,
      );
    });

    const updated = await this.getJob(id);
    if (!updated || updated.version !== expectedVersion + 1) {
      throw fail("VERSION_CONFLICT");
    }
    return updated;
  }

  async reserve({
    providerId,
    windowId,
    quotaWindowId,
    reservationId,
    estimatedTokens,
    estimatedUnits = estimatedTokens,
    quotaUnit = "tokens",
    inputUnitsPerToken = 1,
    outputUnitsPerToken = 1,
    modelId,
    familyId,
    now = this.clock(),
  }) {
    if (!validId(providerId) || !validId(quotaWindowId) ||
        !validId(reservationId) || typeof windowId !== "string" ||
        !windowId || typeof modelId !== "string" || !modelId.trim() ||
        modelId.length > 256 || typeof familyId !== "string" ||
        !familyId.trim() || familyId.length > 128 ||
        !safeInteger(estimatedTokens, 1) ||
        !["tokens", "micro_neurons"].includes(quotaUnit) ||
        !safeInteger(estimatedUnits, 1) ||
        !safeInteger(inputUnitsPerToken, 1) ||
        !safeInteger(outputUnitsPerToken, 1) ||
        (quotaUnit === "tokens" &&
          (estimatedUnits !== estimatedTokens ||
           inputUnitsPerToken !== 1 || outputUnitsPerToken !== 1)) ||
        !safeInteger(now, 1)) {
      throw new TypeError("APPWRITE_QUOTA_RESERVATION_INPUT_INVALID");
    }

    const lockId = await hashId("p", providerId);
    const [provider, quota] = await Promise.all([
      this.#get(this.tables.providerControls, providerId),
      this.#get(this.tables.quotaWindows, quotaWindowId),
    ]);
    if (!providerEligible(provider, now)) {
      return { ok: false, reason: "PROVIDER_NOT_ELIGIBLE" };
    }
    if (!quotaEligible(quota, now, quotaUnit) ||
        quota.providerId !== providerId ||
        quota.windowId !== windowId ||
        estimatedUnits > quota.unitLimit - quota.allocatedUnits) {
      return { ok: false, reason: "QUOTA_NOT_AVAILABLE" };
    }

    try {
      await this.#transaction(async (transactionId) => {
        // The durable provider lock mirrors the existing D1 single-flight rule:
        // never start a second unresolved call for the same provider.
        await this.db.createRow({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          data: {
            providerId,
            reservationId,
            createdAtMs: now,
            status: "reserved",
            releaseAllowed: 1,
            dispatchAllowed: 1,
            settleAllowed: 0,
          },
          transactionId,
        });
        await this.db.createRow({
          databaseId: this.databaseId,
          tableId: this.tables.reservations,
          rowId: reservationId,
          data: {
            providerId,
            windowId,
            quotaWindowId,
            estimatedTokens,
            estimatedUnits,
            quotaUnit,
            inputUnitsPerToken,
            outputUnitsPerToken,
            modelId,
            familyId,
            status: "reserved",
            dispatchStartedAtMs: null,
            actualTokens: null,
            actualUnits: null,
            inputTokens: null,
            outputTokens: null,
            createdAtMs: now,
            settledAtMs: null,
            terminalReason: null,
            version: 1,
          },
          transactionId,
        });

        // Conditional snapshot writes make a stale billing/quota snapshot a
        // no-op. Post-commit nonce checks below fail closed and release any
        // reservation that was staged without both eligibility checks.
        await this.db.updateRows({
          databaseId: this.databaseId,
          tableId: this.tables.providerControls,
          queries: snapshotQueries(this.q, this.tables.providerControls, providerId, provider),
          data: { lastReservationCheckId: reservationId },
          transactionId,
        });
        await this.db.updateRows({
          databaseId: this.databaseId,
          tableId: this.tables.quotaWindows,
          queries: snapshotQueries(this.q, this.tables.quotaWindows, quotaWindowId, quota),
          data: { lastReservationCheckId: reservationId },
          transactionId,
        });

        await this.db.incrementRowColumn({
          databaseId: this.databaseId,
          tableId: this.tables.quotaWindows,
          rowId: quotaWindowId,
          column: "allocatedRequests",
          value: 1,
          max: quota.requestLimit,
          transactionId,
        });
        await this.db.incrementRowColumn({
          databaseId: this.databaseId,
          tableId: this.tables.quotaWindows,
          rowId: quotaWindowId,
          column: "allocatedUnits",
          value: estimatedUnits,
          max: quota.unitLimit,
          transactionId,
        });
      });
    } catch (error) {
      if (isConflict(error)) {
        return { ok: false, reason: "QUOTA_RESERVATION_PENDING_RECONCILIATION" };
      }
      throw error;
    }

    const [verifiedProvider, verifiedQuota] = await Promise.all([
      this.#get(this.tables.providerControls, providerId),
      this.#get(this.tables.quotaWindows, quotaWindowId),
    ]);
    if (verifiedProvider?.lastReservationCheckId !== reservationId ||
        verifiedQuota?.lastReservationCheckId !== reservationId) {
      try {
        await this.releaseNotSent(reservationId, now, "adapter_confirmed_not_sent");
      } catch {
        await this.markUnknown(
          reservationId,
          providerId,
          "usage_or_identity_unverified",
          now,
        ).catch(() => {});
      }
      return { ok: false, reason: "QUOTA_OR_PROVIDER_STATE_CHANGED" };
    }

    return { ok: true, reservationId };
  }

  async #getReservation(reservationId) {
    if (!validId(reservationId)) return null;
    return this.#get(this.tables.reservations, reservationId);
  }

  async markDispatchStarted(reservationId, now = this.clock()) {
    if (!validId(reservationId) || !safeInteger(now, 1)) {
      throw new TypeError("APPWRITE_DISPATCH_MARKER_INPUT_INVALID");
    }
    const reservation = await this.#getReservation(reservationId);
    if (!reservation || reservation.status !== "reserved" ||
        reservation.dispatchStartedAtMs !== null) {
      throw fail("DISPATCH_START_NOT_CONFIRMED");
    }
    const [provider, quota] = await Promise.all([
      this.#get(this.tables.providerControls, reservation.providerId),
      this.#get(this.tables.quotaWindows, reservation.quotaWindowId),
    ]);
    if (!providerEligible(provider, now) ||
        !quotaWindowValid(quota, now, reservation.quotaUnit)) {
      await this.releaseNotSent(
        reservationId,
        now,
        "adapter_confirmed_not_sent",
      );
      throw fail("FREE_ONLY_DISPATCH_BLOCKED");
    }

    const nextEpoch = (provider.dispatchEpoch ?? 0) + 1;
    if (!safeInteger(nextEpoch, 1)) throw fail("PROVIDER_DISPATCH_EPOCH_INVALID");
    const lockId = await hashId("p", reservation.providerId);
    const lock = await this.#get(this.tables.providerLocks, lockId);
    if (!lock || lock.reservationId !== reservationId ||
        lock.status !== "reserved" ||
        lock.releaseAllowed !== 1 || lock.dispatchAllowed !== 1 ||
        lock.settleAllowed !== 0) {
      throw fail("DISPATCH_START_NOT_CONFIRMED");
    }
    try {
      await this.#transaction(async (transactionId) => {
        // Atomic transition gates ensure dispatch-start and pre-dispatch
        // release cannot both win a race over the same reservation.
        await this.db.decrementRowColumn({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          column: "releaseAllowed",
          value: 1,
          min: 0,
          transactionId,
        });
        await this.db.decrementRowColumn({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          column: "dispatchAllowed",
          value: 1,
          min: 0,
          transactionId,
        });
        await this.db.incrementRowColumn({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          column: "settleAllowed",
          value: 1,
          max: 1,
          transactionId,
        });
        await this.db.updateRow({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          data: { status: "dispatch_started" },
          transactionId,
        });
        await this.db.updateRows({
          databaseId: this.databaseId,
          tableId: this.tables.providerControls,
          queries: snapshotQueries(
            this.q,
            this.tables.providerControls,
            reservation.providerId,
            provider,
          ),
          data: {
            dispatchEpoch: nextEpoch,
            lastDispatchCheckId: reservationId,
          },
          transactionId,
        });
        await this.#conditionalUpdate(
          transactionId,
          this.tables.reservations,
          reservationId,
          reservation.version,
          "reserved",
          { dispatchStartedAtMs: now },
          [this.q.isNull("dispatchStartedAtMs")],
        );
      });
    } catch (error) {
      if (isConflict(error)) throw fail("DISPATCH_START_NOT_CONFIRMED");
      throw error;
    }

    const [confirmedProvider, confirmedReservation] = await Promise.all([
      this.#get(this.tables.providerControls, reservation.providerId),
      this.#getReservation(reservationId),
    ]);
    if (confirmedProvider?.lastDispatchCheckId !== reservationId ||
        confirmedProvider?.dispatchEpoch !== nextEpoch ||
        confirmedReservation?.dispatchStartedAtMs !== now ||
        confirmedReservation?.version !== reservation.version + 1) {
      await this.markUnknown(
        reservationId,
        reservation.providerId,
        "usage_or_identity_unverified",
        now,
      ).catch(() => {});
      throw fail("DISPATCH_START_NOT_CONFIRMED");
    }
  }

  async settle(reservationId, usage, now = this.clock(), {
    actualUnits,
    quotaUnit = "tokens",
  } = {}) {
    if (!validId(reservationId) || !usage ||
        !safeInteger(usage.inputTokens) ||
        !safeInteger(usage.outputTokens) ||
        !safeInteger(usage.inputTokens + usage.outputTokens) ||
        (actualUnits !== undefined && !safeInteger(actualUnits)) ||
        !["tokens", "micro_neurons"].includes(quotaUnit) ||
        (quotaUnit === "micro_neurons" && actualUnits === undefined) ||
        !safeInteger(now, 1)) {
      throw new TypeError("APPWRITE_QUOTA_SETTLEMENT_INPUT_INVALID");
    }
    const reservation = await this.#getReservation(reservationId);
    if (!reservation || reservation.status !== "reserved" ||
        reservation.dispatchStartedAtMs === null ||
        reservation.quotaUnit !== quotaUnit) {
      throw fail("QUOTA_SETTLEMENT_NOT_APPLIED");
    }

    const actualTokens = usage.inputTokens + usage.outputTokens;
    const settledUnits = actualUnits === undefined ? actualTokens : actualUnits;
    const delta = settledUnits - reservation.estimatedUnits;

    try {
      const lockId = await hashId("p", reservation.providerId);
      const lock = await this.#get(this.tables.providerLocks, lockId);
      if (!lock || lock.reservationId !== reservationId ||
          lock.status !== "dispatch_started" || lock.settleAllowed !== 1) {
        throw fail("QUOTA_SETTLEMENT_NOT_APPLIED");
      }
      await this.#transaction(async (transactionId) => {
        await this.db.decrementRowColumn({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          column: "settleAllowed",
          value: 1,
          min: 0,
          transactionId,
        });
        if (delta > 0) {
          const quota = await this.#get(this.tables.quotaWindows, reservation.quotaWindowId);
          if (!quota) throw fail("QUOTA_WINDOW_NOT_FOUND");
          await this.db.incrementRowColumn({
            databaseId: this.databaseId,
            tableId: this.tables.quotaWindows,
            rowId: reservation.quotaWindowId,
            column: "allocatedUnits",
            value: delta,
            max: quota.unitLimit,
            transactionId,
          });
        } else if (delta < 0) {
          await this.db.decrementRowColumn({
            databaseId: this.databaseId,
            tableId: this.tables.quotaWindows,
            rowId: reservation.quotaWindowId,
            column: "allocatedUnits",
            value: -delta,
            min: 0,
            transactionId,
          });
        }

        await this.#conditionalUpdate(
          transactionId,
          this.tables.reservations,
          reservationId,
          reservation.version,
          "reserved",
          {
            status: "settled",
            actualTokens,
            actualUnits: settledUnits,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            settledAtMs: now,
            terminalReason: "quota_settlement",
          },
        );
        await this.db.deleteRow({
          databaseId: this.databaseId,
          tableId: this.tables.providerLocks,
          rowId: lockId,
          transactionId,
        });
      });
    } catch (error) {
      if (delta > 0 && isConflict(error)) {
        await this.markUnknown(
          reservationId,
          reservation.providerId,
          "quota_settlement_failed",
          now,
        ).catch(() => {});
        throw fail("QUOTA_SETTLEMENT_EXCEEDED_ALLOWANCE");
      }
      if (isConflict(error)) throw fail("QUOTA_SETTLEMENT_NOT_APPLIED");
      throw error;
    }
  }

  async releaseNotSent(
    reservationId,
    now = this.clock(),
    reason = "adapter_confirmed_not_sent",
  ) {
    if (!validId(reservationId) || !safeInteger(now, 1) ||
        !["adapter_confirmed_not_sent", "reservation_expired_before_dispatch"].includes(reason)) {
      throw new TypeError("APPWRITE_RESERVATION_RELEASE_INPUT_INVALID");
    }
    const reservation = await this.#getReservation(reservationId);
    if (!reservation || reservation.status !== "reserved" ||
        reservation.dispatchStartedAtMs !== null) {
      throw fail("QUOTA_RESERVATION_RELEASE_NOT_APPLIED");
    }
    const lockId = await hashId("p", reservation.providerId);
    const lock = await this.#get(this.tables.providerLocks, lockId);
    if (!lock || lock.reservationId !== reservationId ||
        lock.status !== "reserved" || lock.releaseAllowed !== 1 ||
        lock.dispatchAllowed !== 1 || lock.settleAllowed !== 0) {
      throw fail("QUOTA_RESERVATION_RELEASE_NOT_APPLIED");
    }
    await this.#transaction(async (transactionId) => {
      // The first transition consumes releaseAllowed. A concurrent dispatch
      // start consumes the same counter, so only one transaction can commit.
      await this.db.decrementRowColumn({
        databaseId: this.databaseId,
        tableId: this.tables.providerLocks,
        rowId: lockId,
        column: "releaseAllowed",
        value: 1,
        min: 0,
        transactionId,
      });
      await this.db.decrementRowColumn({
        databaseId: this.databaseId,
        tableId: this.tables.quotaWindows,
        rowId: reservation.quotaWindowId,
        column: "allocatedRequests",
        value: 1,
        min: 0,
        transactionId,
      });
      await this.db.decrementRowColumn({
        databaseId: this.databaseId,
        tableId: this.tables.quotaWindows,
        rowId: reservation.quotaWindowId,
        column: "allocatedUnits",
        value: reservation.estimatedUnits,
        min: 0,
        transactionId,
      });
      await this.#conditionalUpdate(
        transactionId,
        this.tables.reservations,
        reservationId,
        reservation.version,
        "reserved",
        {
          status: "released",
          terminalReason: reason,
          settledAtMs: now,
        },
        [this.q.isNull("dispatchStartedAtMs")],
      );
      await this.db.deleteRow({
        databaseId: this.databaseId,
        tableId: this.tables.providerLocks,
        rowId: lockId,
        transactionId,
      });
    });
  }

  async markUnknown(
    reservationId,
    providerId,
    reason = "unknown_outcome",
    now = this.clock(),
  ) {
    const allowed = new Set([
      "unknown_outcome",
      "usage_or_identity_unverified",
      "quota_settlement_failed",
      "dispatch_timeout_unknown",
    ]);
    if (!validId(reservationId) || !validId(providerId) ||
        !allowed.has(reason) || !safeInteger(now, 1)) {
      throw new TypeError("APPWRITE_UNKNOWN_OUTCOME_INPUT_INVALID");
    }
    const reservation = await this.#getReservation(reservationId);
    if (!reservation || reservation.providerId !== providerId ||
        reservation.status !== "reserved" ||
        reservation.dispatchStartedAtMs === null) {
      throw fail("QUOTA_UNKNOWN_OUTCOME_NOT_RECORDED");
    }
    const lockId = await hashId("p", providerId);
    const lock = await this.#get(this.tables.providerLocks, lockId);
    if (!lock || lock.reservationId !== reservationId ||
        lock.status !== "dispatch_started" || lock.settleAllowed !== 1) {
      throw fail("QUOTA_UNKNOWN_OUTCOME_NOT_RECORDED");
    }
    await this.#transaction(async (transactionId) => {
      await this.db.decrementRowColumn({
        databaseId: this.databaseId,
        tableId: this.tables.providerLocks,
        rowId: lockId,
        column: "settleAllowed",
        value: 1,
        min: 0,
        transactionId,
      });
      await this.#conditionalUpdate(
        transactionId,
        this.tables.reservations,
        reservationId,
        reservation.version,
        "reserved",
        {
          status: "unknown",
          terminalReason: reason,
          settledAtMs: now,
        },
      );
      await this.db.updateRow({
        databaseId: this.databaseId,
        tableId: this.tables.providerLocks,
        rowId: lockId,
        data: { status: "unknown" },
        transactionId,
      });
      await this.db.updateRow({
        databaseId: this.databaseId,
        tableId: this.tables.providerControls,
        rowId: providerId,
        data: {
          dispatchHold: true,
          holdReason: reason,
          holdUpdatedAtMs: now,
        },
        transactionId,
      });
      // Keep the provider lock and allocated quota until a human reconciles it.
    });
  }

  async holdProvider(providerId, reason, now = this.clock()) {
    if (!validId(providerId) || typeof reason !== "string" ||
        reason.length < 1 || reason.length > 128 || !safeInteger(now, 1)) {
      throw new TypeError("APPWRITE_PROVIDER_HOLD_INPUT_INVALID");
    }
    await this.db.updateRow({
      databaseId: this.databaseId,
      tableId: this.tables.providerControls,
      rowId: providerId,
      data: {
        dispatchHold: true,
        holdReason: reason,
        holdUpdatedAtMs: now,
      },
    });
  }

  async reconcileStaleReservations({ now = this.clock(), batchSize = 25 } = {}) {
    if (!safeInteger(now, 1) || !safeInteger(batchSize, 1) || batchSize > 100) {
      throw new TypeError("APPWRITE_RESERVATION_RECONCILIATION_INPUT_INVALID");
    }
    const beforeDispatchMs = 2 * 60 * 1000;
    const afterDispatchMs = 30 * 60 * 1000;
    const undispatched = await this.db.listRows({
      databaseId: this.databaseId,
      tableId: this.tables.reservations,
      queries: [
        this.q.equal("status", "reserved"),
        this.q.isNull("dispatchStartedAtMs"),
        this.q.lessThanEqual("createdAtMs", now - beforeDispatchMs),
        this.q.orderAsc("createdAtMs"),
        this.q.limit(batchSize),
      ],
    });
    const dispatched = await this.db.listRows({
      databaseId: this.databaseId,
      tableId: this.tables.reservations,
      queries: [
        this.q.equal("status", "reserved"),
        this.q.greaterThan("dispatchStartedAtMs", 0),
        this.q.lessThanEqual("dispatchStartedAtMs", now - afterDispatchMs),
        this.q.orderAsc("dispatchStartedAtMs"),
        this.q.limit(batchSize),
      ],
    });
    let releasedBeforeDispatch = 0;
    let markedUnknownAfterDispatch = 0;
    for (const row of undispatched.rows || []) {
      try {
        await this.releaseNotSent(
          row.$id,
          now,
          "reservation_expired_before_dispatch",
        );
        releasedBeforeDispatch += 1;
      } catch {
        // A concurrent transition or storage ambiguity is left for a later pass.
      }
    }
    for (const row of dispatched.rows || []) {
      try {
        await this.markUnknown(
          row.$id,
          row.providerId,
          "dispatch_timeout_unknown",
          now,
        );
        markedUnknownAfterDispatch += 1;
      } catch {
        // Never release a reservation after a dispatch may have occurred.
      }
    }
    return { releasedBeforeDispatch, markedUnknownAfterDispatch };
  }
}
