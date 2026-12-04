/**
 * Cloudflare D1 / SQLite-backed quota reservation ledger.
 * The migration's triggers enforce quota checks and counter updates atomically.
 */
export class D1QuotaLedger {
  constructor(database) {
    if (!database || typeof database.prepare !== "function") {
      throw new TypeError("A D1-compatible database binding is required.");
    }
    this.database = database;
  }

  async reserve({ providerId, windowId, reservationId, estimatedTokens, now }) {
    if (
      typeof providerId !== "string" ||
      typeof windowId !== "string" ||
      typeof reservationId !== "string" ||
      !Number.isSafeInteger(estimatedTokens) ||
      estimatedTokens <= 0 ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid quota reservation input.");
    }

    try {
      await this.database.prepare(
        "INSERT INTO quota_reservations " +
        "(reservation_id, provider_id, window_id, estimated_tokens, status, created_at_ms) " +
        "VALUES (?, ?, ?, ?, 'reserved', ?)",
      ).bind(reservationId, providerId, windowId, estimatedTokens, now).run();

      return { ok: true, reservationId };
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (
        message.includes("QUOTA_NOT_AVAILABLE") ||
        message.includes("UNIQUE constraint failed")
      ) {
        return { ok: false, reason: "QUOTA_NOT_AVAILABLE" };
      }
      throw error;
    }
  }

  async settle(reservationId, actualTokens, now = Date.now()) {
    if (
      typeof reservationId !== "string" ||
      !Number.isSafeInteger(actualTokens) ||
      actualTokens < 0 ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid quota settlement input.");
    }

    const result = await this.database.prepare(
      "UPDATE quota_reservations " +
      "SET status = 'settled', actual_tokens = ?, settled_at_ms = ? " +
      "WHERE reservation_id = ? AND status = 'reserved'",
    ).bind(actualTokens, now, reservationId).run();

    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("QUOTA_SETTLEMENT_NOT_APPLIED");
    }
  }

  async releaseNotSent(reservationId, now = Date.now()) {
    if (typeof reservationId !== "string" || !Number.isSafeInteger(now)) {
      throw new TypeError("Invalid reservation release input.");
    }

    const result = await this.database.prepare(
      "UPDATE quota_reservations " +
      "SET status = 'released', settled_at_ms = ? " +
      "WHERE reservation_id = ? AND status = 'reserved'",
    ).bind(now, reservationId).run();

    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("QUOTA_RESERVATION_RELEASE_NOT_APPLIED");
    }
  }

  async markUnknown(reservationId, providerId, now = Date.now()) {
    if (
      typeof reservationId !== "string" ||
      typeof providerId !== "string" ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid unknown-outcome input.");
    }

    const result = await this.database.prepare(
      "UPDATE quota_reservations " +
      "SET status = 'unknown', settled_at_ms = ? " +
      "WHERE reservation_id = ? AND provider_id = ? AND status = 'reserved'",
    ).bind(now, reservationId, providerId).run();

    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("QUOTA_UNKNOWN_OUTCOME_NOT_RECORDED");
    }
  }

  async holdProvider(providerId, reason, now = Date.now()) {
    if (
      typeof providerId !== "string" ||
      typeof reason !== "string" ||
      !Number.isSafeInteger(now)
    ) {
      throw new TypeError("Invalid provider hold input.");
    }

    const result = await this.database.prepare(
      "UPDATE provider_controls " +
      "SET dispatch_hold = 1, hold_reason = ?, updated_at_ms = ? " +
      "WHERE provider_id = ?",
    ).bind(reason, now, providerId).run();

    if (!result || !result.meta || result.meta.changes !== 1) {
      throw new Error("PROVIDER_HOLD_NOT_APPLIED");
    }
  }
}
