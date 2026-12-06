const FREE_MONTHLY_CREDIT_CEILING = 1_000;
const MAX_VERIFICATION_AGE_MS = 60 * 60 * 1_000;

function monthWindow(now) {
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const windowId = [
    String(date.getUTCFullYear()).padStart(4, "0"),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
  ].join("-");
  return { start, windowId };
}

/**
 * D1-backed, fail-closed accounting for one-credit basic Tavily searches.
 * A credit is consumed before dispatch and never refunded automatically.
 * This intentionally sacrifices availability rather than risking paid usage
 * or repeating an ambiguous request.
 */
export class D1WebSearchLedger {
  constructor(database, { newId = () => crypto.randomUUID() } = {}) {
    if (!database || typeof database.prepare !== "function") {
      throw new TypeError("D1WebSearchLedger requires a D1-compatible database.");
    }
    if (typeof newId !== "function") throw new TypeError("newId must be a function.");
    this.database = database;
    this.newId = newId;
  }

  async reserveBasicSearch({ now = Date.now() } = {}) {
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid search reservation time.");
    const { start, windowId } = monthWindow(now);
    let row;
    try {
      row = await this.database.prepare(
        "UPDATE web_search_quota " +
        "SET used_credits = used_credits + 1 " +
        "WHERE provider_id = 'tavily' AND window_id = ? " +
        "AND enabled = 1 AND free_only_ack = 1 " +
        "AND verified_at_ms >= ? AND verified_at_ms >= ? AND verified_at_ms <= ? " +
        "AND verified_remaining_credits BETWEEN 1 AND ? " +
        "AND used_credits < verified_remaining_credits " +
        "RETURNING used_credits, verified_remaining_credits",
      ).bind(
        windowId,
        start,
        Math.max(start, now - MAX_VERIFICATION_AGE_MS),
        now,
        FREE_MONTHLY_CREDIT_CEILING,
      ).first();
    } catch {
      const error = new Error("WEB_SEARCH_QUOTA_UNVERIFIED");
      error.code = "WEB_SEARCH_QUOTA_UNVERIFIED";
      throw error;
    }

    if (!row) {
      const error = new Error("WEB_SEARCH_QUOTA_UNVERIFIED");
      error.code = "WEB_SEARCH_QUOTA_UNVERIFIED";
      throw error;
    }

    const attemptId = this.newId();
    try {
      await this.database.prepare(
        "INSERT INTO web_search_attempts " +
        "(attempt_id, provider_id, window_id, status, created_at_ms) " +
        "VALUES (?, 'tavily', ?, 'reserved', ?)",
      ).bind(attemptId, windowId, now).run();
    } catch {
      // The credit counter was already incremented. Keep it consumed.
      const error = new Error("WEB_SEARCH_LEDGER_FAILED");
      error.code = "WEB_SEARCH_LEDGER_FAILED";
      throw error;
    }
    return { attemptId, windowId, usedCredits: row.used_credits };
  }

  async markDispatchStarted(attemptId, { now = Date.now() } = {}) {
    const result = await this.database.prepare(
      "UPDATE web_search_attempts SET status = 'dispatch_started', dispatch_started_at_ms = ? " +
      "WHERE attempt_id = ? AND status = 'reserved'",
    ).bind(now, attemptId).run();
    if (Number(result?.meta?.changes || 0) !== 1) {
      const error = new Error("WEB_SEARCH_ATTEMPT_STATE_INVALID");
      error.code = "WEB_SEARCH_ATTEMPT_STATE_INVALID";
      throw error;
    }
  }

  async markCompleted(attemptId, { now = Date.now(), resultCount = 0 } = {}) {
    const result = await this.database.prepare(
      "UPDATE web_search_attempts SET status = 'completed', completed_at_ms = ?, result_count = ? " +
      "WHERE attempt_id = ? AND status = 'dispatch_started'",
    ).bind(now, resultCount, attemptId).run();
    if (Number(result?.meta?.changes || 0) !== 1) {
      const error = new Error("WEB_SEARCH_ATTEMPT_STATE_INVALID");
      error.code = "WEB_SEARCH_ATTEMPT_STATE_INVALID";
      throw error;
    }
  }

  async markUnknown(attemptId, { now = Date.now(), code = "WEB_SEARCH_OUTCOME_UNKNOWN" } = {}) {
    const result = await this.database.prepare(
      "UPDATE web_search_attempts SET status = 'unknown', completed_at_ms = ?, error_code = ? " +
      "WHERE attempt_id = ? AND status IN ('reserved', 'dispatch_started')",
    ).bind(now, String(code).slice(0, 80), attemptId).run();
    if (Number(result?.meta?.changes || 0) !== 1) {
      const error = new Error("WEB_SEARCH_ATTEMPT_STATE_INVALID");
      error.code = "WEB_SEARCH_ATTEMPT_STATE_INVALID";
      throw error;
    }
  }
}

export { FREE_MONTHLY_CREDIT_CEILING, MAX_VERIFICATION_AGE_MS };
