-- Tavily free-tier web search accounting. No row is inserted by this migration;
-- the provider remains disabled until the owner verifies account plan/quota and seeds a row.
CREATE TABLE IF NOT EXISTS web_search_quota (
  provider_id TEXT NOT NULL CHECK (provider_id = 'tavily'),
  window_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  free_only_ack INTEGER NOT NULL DEFAULT 0 CHECK (free_only_ack IN (0, 1)),
  verified_remaining_credits INTEGER NOT NULL DEFAULT 0
    CHECK (verified_remaining_credits BETWEEN 0 AND 1000),
  used_credits INTEGER NOT NULL DEFAULT 0
    CHECK (used_credits >= 0 AND used_credits <= verified_remaining_credits),
  verified_at_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider_id, window_id)
);

CREATE TABLE IF NOT EXISTS web_search_attempts (
  attempt_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL CHECK (provider_id = 'tavily'),
  window_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'dispatch_started', 'completed', 'unknown')),
  created_at_ms INTEGER NOT NULL,
  dispatch_started_at_ms INTEGER,
  completed_at_ms INTEGER,
  result_count INTEGER CHECK (result_count IS NULL OR result_count BETWEEN 0 AND 5),
  error_code TEXT,
  FOREIGN KEY (provider_id, window_id)
    REFERENCES web_search_quota(provider_id, window_id)
);

CREATE INDEX IF NOT EXISTS idx_web_search_attempts_window
  ON web_search_attempts(provider_id, window_id, status);

CREATE TRIGGER IF NOT EXISTS trg_web_search_attempt_terminal_immutable
BEFORE UPDATE OF status ON web_search_attempts
WHEN OLD.status IN ('completed', 'unknown') AND NEW.status <> OLD.status
BEGIN
  SELECT RAISE(ABORT, 'terminal web search attempts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_web_search_attempt_order
BEFORE UPDATE OF status ON web_search_attempts
WHEN (OLD.status = 'reserved' AND NEW.status NOT IN ('dispatch_started', 'unknown'))
  OR (OLD.status = 'dispatch_started' AND NEW.status NOT IN ('completed', 'unknown'))
BEGIN
  SELECT RAISE(ABORT, 'invalid web search attempt transition');
END;

CREATE TRIGGER IF NOT EXISTS trg_web_search_usage_monotonic
BEFORE UPDATE OF used_credits ON web_search_quota
WHEN NEW.used_credits < OLD.used_credits
BEGIN
  SELECT RAISE(ABORT, 'web search usage cannot be refunded automatically');
END;
