/**
 * Cloudflare D1 / SQLite-backed quota reservation ledger.
 * Terminal state transitions create their audit rows inside SQLite triggers.
 */
export class D1QuotaLedger {
  constructor(database) {
    if (!database || typeof database.prepare !== "function") {
      throw new TypeError("A D1-compatible database binding is required.");
    }
    this.database = database;
  }

  async reserve({ providerId, windowId, reservationId, estimatedTokens, modelId, familyId, now }) {
    if (
      typeof providerId !== "string" || typeof windowId !== "string" ||
      typeof reservationId !== "string" ||
      typeof modelId !== "string" || modelId.trim().length === 0 || modelId.length > 256 ||
      typeof familyId !== "string" || familyId.trim().length === 0 || familyId.length > 128 ||
      !Number.isSafeInteger(estimatedTokens) || estimatedTokens <= 0 ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid quota reservation input.");
    }

    try {
      await this.database.prepare(
        "INSERT INTO quota_reservations " +
        "(reservation_id, provider_id, window_id, estimated_tokens, status, created_at_ms, model_id, family_id) " +
        "VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?)",
      ).bind(reservationId, providerId, windowId, estimatedTokens, now, modelId, familyId).run();
      return { ok: true, reservationId };
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (message.includes("QUOTA_NOT_AVAILABLE") || message.includes("UNIQUE constraint failed")) {
        return { ok: false, reason: "QUOTA_NOT_AVAILABLE" };
      }
      if (message.includes("QUOTA_RESERVATION_PENDING_RECONCILIATION")) {
        return { ok: false, reason: "QUOTA_RESERVATION_PENDING_RECONCILIATION" };
      }
      throw error;
    }
  }

  async settle(reservationId, usage, now = Date.now()) {
    if (
      typeof reservationId !== "string" || !usage || typeof usage !== "object" ||
      !Number.isSafeInteger(usage.inputTokens) || usage.inputTokens < 0 ||
      !Number.isSafeInteger(usage.outputTokens) || usage.outputTokens < 0 ||
      !Number.isSafeInteger(usage.inputTokens + usage.outputTokens) ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid quota settlement input.");
    }

    const actualTokens = usage.inputTokens + usage.outputTokens;
    const result = await this.database.prepare(
      "UPDATE quota_reservations " +
      "SET status = 'settled', actual_tokens = ?, input_tokens = ?, output_tokens = ?, settled_at_ms = ? " +
      "WHERE reservation_id = ? AND status = 'reserved'",
    ).bind(actualTokens, usage.inputTokens, usage.outputTokens, now, reservationId).run();
    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("QUOTA_SETTLEMENT_NOT_APPLIED");
    }
  }

  async releaseNotSent(reservationId, now = Date.now()) {
    if (typeof reservationId !== "string" || !Number.isSafeInteger(now)) {
      throw new TypeError("Invalid reservation release input.");
    }
    const result = await this.database.prepare(
      "UPDATE quota_reservations SET status = 'released', settled_at_ms = ? " +
      "WHERE reservation_id = ? AND status = 'reserved'",
    ).bind(now, reservationId).run();
    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("QUOTA_RESERVATION_RELEASE_NOT_APPLIED");
    }
  }

  async markUnknown(reservationId, providerId, reason = "unknown_outcome", now = Date.now()) {
    const allowedReasons = new Set([
      "unknown_outcome", "usage_or_identity_unverified", "quota_settlement_failed",
    ]);
    if (
      typeof reservationId !== "string" || typeof providerId !== "string" ||
      !allowedReasons.has(reason) || !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid unknown-outcome input.");
    }
    const result = await this.database.prepare(
      "UPDATE quota_reservations SET status = 'unknown', terminal_reason = ?, settled_at_ms = ? " +
      "WHERE reservation_id = ? AND provider_id = ? AND status = 'reserved'",
    ).bind(reason, now, reservationId, providerId).run();
    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("QUOTA_UNKNOWN_OUTCOME_NOT_RECORDED");
    }
  }

  async holdProvider(providerId, reason, now = Date.now()) {
    if (typeof providerId !== "string" || typeof reason !== "string" || !Number.isSafeInteger(now)) {
      throw new TypeError("Invalid provider hold input.");
    }
    const result = await this.database.prepare(
      "UPDATE provider_controls SET dispatch_hold = 1, hold_reason = ?, updated_at_ms = ? " +
      "WHERE provider_id = ?",
    ).bind(reason, now, providerId).run();
    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("PROVIDER_HOLD_NOT_APPLIED");
    }
  }
}
