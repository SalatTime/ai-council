/**
 * Cloudflare D1 / SQLite quota ledger. Terminal audit is generated atomically by DB triggers.
 */
export class D1QuotaLedger {
  constructor(database) {
    if (!database || typeof database.prepare !== "function") throw new TypeError("D1 binding required.");
    this.database = database;
  }

  async reserve({
    providerId,
    windowId,
    reservationId,
    estimatedTokens,
    estimatedUnits = estimatedTokens,
    quotaUnit = "tokens",
    inputUnitsPerToken = 1,
    outputUnitsPerToken = 1,
    modelId,
    familyId,
    now,
  }) {
    if (
      typeof providerId !== "string" || typeof windowId !== "string" ||
      typeof reservationId !== "string" ||
      typeof modelId !== "string" || !modelId.trim() || modelId.length > 256 ||
      typeof familyId !== "string" || !familyId.trim() || familyId.length > 128 ||
      !Number.isSafeInteger(estimatedTokens) || estimatedTokens <= 0 ||
      !["tokens", "micro_neurons"].includes(quotaUnit) ||
      !Number.isSafeInteger(estimatedUnits) || estimatedUnits <= 0 ||
      !Number.isSafeInteger(inputUnitsPerToken) || inputUnitsPerToken <= 0 ||
      !Number.isSafeInteger(outputUnitsPerToken) || outputUnitsPerToken <= 0 ||
      (quotaUnit === "tokens" && (
        estimatedUnits !== estimatedTokens ||
        inputUnitsPerToken !== 1 ||
        outputUnitsPerToken !== 1
      )) ||
      !Number.isSafeInteger(now)
    ) throw new TypeError("Invalid quota reservation input.");

    try {
      await this.database.prepare(
        "INSERT INTO quota_reservations " +
        "(reservation_id, provider_id, window_id, estimated_tokens, status, created_at_ms, model_id, family_id, quota_unit, estimated_units, input_units_per_token, output_units_per_token) " +
        "VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        reservationId, providerId, windowId, estimatedTokens, now,
        modelId, familyId, quotaUnit, estimatedUnits,
        inputUnitsPerToken, outputUnitsPerToken,
      ).run();
      return { ok: true, reservationId };
    } catch (error) {
      const message = String(error?.message || error);
      if (message.includes("QUOTA_NOT_AVAILABLE") || message.includes("UNIQUE constraint failed")) {
        return { ok: false, reason: "QUOTA_NOT_AVAILABLE" };
      }
      if (message.includes("QUOTA_RESERVATION_PENDING_RECONCILIATION")) {
        return { ok: false, reason: "QUOTA_RESERVATION_PENDING_RECONCILIATION" };
      }
      throw error;
    }
  }

  async markDispatchStarted(reservationId, now = Date.now()) {
    if (typeof reservationId !== "string" || !Number.isSafeInteger(now)) {
      throw new TypeError("Invalid dispatch marker input.");
    }
    const result = await this.database.prepare(
      "UPDATE quota_reservations SET dispatch_started_at_ms = ? " +
      "WHERE reservation_id = ? AND status = 'reserved' AND dispatch_started_at_ms IS NULL",
    ).bind(now, reservationId).run();
    if (!result?.meta || result.meta.changes !== 1) throw new Error("DISPATCH_START_NOT_CONFIRMED");
  }

  async settle(reservationId, usage, now = Date.now(), {
    actualUnits,
    quotaUnit = "tokens",
  } = {}) {
    if (
      typeof reservationId !== "string" || !usage || typeof usage !== "object" ||
      !Number.isSafeInteger(usage.inputTokens) || usage.inputTokens < 0 ||
      !Number.isSafeInteger(usage.outputTokens) || usage.outputTokens < 0 ||
      !Number.isSafeInteger(usage.inputTokens + usage.outputTokens) ||
      (actualUnits !== undefined &&
        (!Number.isSafeInteger(actualUnits) || actualUnits < 0)) ||
      !["tokens", "micro_neurons"].includes(quotaUnit) ||
      (quotaUnit === "micro_neurons" && actualUnits === undefined) ||
      !Number.isSafeInteger(now)
    ) throw new TypeError("Invalid quota settlement input.");
    const actual = usage.inputTokens + usage.outputTokens;
    const settledUnits = actualUnits === undefined ? actual : actualUnits;
    const result = await this.database.prepare(
      "UPDATE quota_reservations SET status='settled', actual_tokens=?, actual_units=?, input_tokens=?, " +
      "output_tokens=?, settled_at_ms=?, terminal_reason='quota_settlement' " +
      "WHERE reservation_id=? AND status='reserved' AND dispatch_started_at_ms IS NOT NULL",
    ).bind(
      actual, settledUnits, usage.inputTokens, usage.outputTokens, now, reservationId,
    ).run();
    if (!result?.meta || result.meta.changes !== 1) throw new Error("QUOTA_SETTLEMENT_NOT_APPLIED");
  }

  async releaseNotSent(reservationId, now = Date.now(), reason = "adapter_confirmed_not_sent") {
    if (
      typeof reservationId !== "string" || !Number.isSafeInteger(now) ||
      !["adapter_confirmed_not_sent", "reservation_expired_before_dispatch"].includes(reason)
    ) throw new TypeError("Invalid reservation release input.");
    const result = await this.database.prepare(
      "UPDATE quota_reservations SET status='released', terminal_reason=?, settled_at_ms=? " +
      "WHERE reservation_id=? AND status='reserved' AND dispatch_started_at_ms IS NULL",
    ).bind(reason, now, reservationId).run();
    if (!result?.meta || result.meta.changes !== 1) throw new Error("QUOTA_RESERVATION_RELEASE_NOT_APPLIED");
  }

  async markUnknown(reservationId, providerId, reason = "unknown_outcome", now = Date.now()) {
    if (
      typeof reservationId !== "string" || typeof providerId !== "string" ||
      !["unknown_outcome","usage_or_identity_unverified","quota_settlement_failed","dispatch_timeout_unknown"].includes(reason) ||
      !Number.isSafeInteger(now)
    ) throw new TypeError("Invalid unknown-outcome input.");
    const result = await this.database.prepare(
      "UPDATE quota_reservations SET status='unknown', terminal_reason=?, settled_at_ms=? " +
      "WHERE reservation_id=? AND provider_id=? AND status='reserved' AND dispatch_started_at_ms IS NOT NULL",
    ).bind(reason, now, reservationId, providerId).run();
    if (!result?.meta || result.meta.changes !== 1) throw new Error("QUOTA_UNKNOWN_OUTCOME_NOT_RECORDED");
  }

  async reconcileStaleReservations({ now = Date.now(), batchSize = 25 } = {}) {
    const beforeDispatchMs = 2 * 60 * 1000;
    const afterDispatchMs = 30 * 60 * 1000;
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) {
      throw new TypeError("Invalid reservation reconciliation input.");
    }
    const released = await this.database.prepare(
      "UPDATE quota_reservations SET status='released', terminal_reason='reservation_expired_before_dispatch', settled_at_ms=? " +
      "WHERE reservation_id IN (SELECT reservation_id FROM quota_reservations " +
      "WHERE status='reserved' AND dispatch_started_at_ms IS NULL AND created_at_ms<=? " +
      "ORDER BY created_at_ms ASC LIMIT ?)",
    ).bind(now, now - beforeDispatchMs, batchSize).run();
    const unknown = await this.database.prepare(
      "UPDATE quota_reservations SET status='unknown', terminal_reason='dispatch_timeout_unknown', settled_at_ms=? " +
      "WHERE reservation_id IN (SELECT reservation_id FROM quota_reservations " +
      "WHERE status='reserved' AND dispatch_started_at_ms IS NOT NULL AND dispatch_started_at_ms<=? " +
      "ORDER BY dispatch_started_at_ms ASC LIMIT ?)",
    ).bind(now, now - afterDispatchMs, batchSize).run();
    return {
      releasedBeforeDispatch: released?.meta?.changes ?? 0,
      markedUnknownAfterDispatch: unknown?.meta?.changes ?? 0,
    };
  }

  async holdProvider(providerId, reason, now = Date.now()) {
    if (typeof providerId !== "string" || typeof reason !== "string" || !Number.isSafeInteger(now)) {
      throw new TypeError("Invalid provider hold input.");
    }
    const result = await this.database.prepare(
      "UPDATE provider_controls SET dispatch_hold=1, hold_reason=?, updated_at_ms=? WHERE provider_id=?",
    ).bind(reason, now, providerId).run();
    if (!result?.meta || result.meta.changes !== 1) throw new Error("PROVIDER_HOLD_NOT_APPLIED");
  }
}
