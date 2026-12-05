-- AI Council quota ledger (SQLite / Cloudflare D1 compatible)
-- Apply as a migration. New providers and quota windows are inactive by default.

CREATE TABLE IF NOT EXISTS provider_controls (
  provider_id TEXT PRIMARY KEY,
  free_status TEXT NOT NULL DEFAULT 'BILLING_RISK'
    CHECK (free_status IN (
      'VERIFIED_FREE', 'FREE_WITH_RESTRICTIONS', 'TRIAL_ONLY',
      'CARD_REQUIRED', 'BILLING_RISK', 'RETIRED'
    )),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  billing_verified INTEGER NOT NULL DEFAULT 0 CHECK (billing_verified IN (0, 1)),
  official_evidence_verified INTEGER NOT NULL DEFAULT 0 CHECK (official_evidence_verified IN (0, 1)),
  registry_evidence_valid_until_ms INTEGER,
  human_approved INTEGER NOT NULL DEFAULT 0 CHECK (human_approved IN (0, 1)),
  trial_approved INTEGER NOT NULL DEFAULT 0 CHECK (trial_approved IN (0, 1)),
  trial_ends_at_ms INTEGER,
  restrictions_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (restrictions_acknowledged IN (0, 1)),
  paid_path_enabled INTEGER NOT NULL DEFAULT 1 CHECK (paid_path_enabled IN (0, 1)),
  auto_recharge_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_recharge_enabled IN (0, 1)),
  card_required INTEGER NOT NULL DEFAULT 1 CHECK (card_required IN (0, 1)),
  card_present INTEGER NOT NULL DEFAULT 1 CHECK (card_present IN (0, 1)),
  dispatch_hold INTEGER NOT NULL DEFAULT 1 CHECK (dispatch_hold IN (0, 1)),
  hold_reason TEXT,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_quota_windows (
  provider_id TEXT NOT NULL,
  window_id TEXT NOT NULL,
  quota_state TEXT NOT NULL DEFAULT 'unknown'
    CHECK (quota_state IN ('available', 'exhausted', 'unknown', 'expired')),
  evidence_source TEXT,
  evidence_checked_at_ms INTEGER,
  evidence_valid_until_ms INTEGER,
  request_limit INTEGER NOT NULL CHECK (request_limit >= 0),
  token_limit INTEGER NOT NULL CHECK (token_limit >= 0),
  used_requests INTEGER NOT NULL DEFAULT 0 CHECK (used_requests >= 0),
  used_tokens INTEGER NOT NULL DEFAULT 0 CHECK (used_tokens >= 0),
  reserved_requests INTEGER NOT NULL DEFAULT 0 CHECK (reserved_requests >= 0),
  reserved_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  PRIMARY KEY (provider_id, window_id),
  FOREIGN KEY (provider_id) REFERENCES provider_controls(provider_id)
);

CREATE TABLE IF NOT EXISTS quota_reservations (
  reservation_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  window_id TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL CHECK (estimated_tokens > 0),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'unknown', 'released')),
  actual_tokens INTEGER,
  created_at_ms INTEGER NOT NULL,
  settled_at_ms INTEGER,
  FOREIGN KEY (provider_id, window_id)
    REFERENCES provider_quota_windows(provider_id, window_id)
);

CREATE INDEX IF NOT EXISTS idx_quota_reservations_provider
  ON quota_reservations(provider_id, window_id, status);

-- A single INSERT is the atomic reservation boundary. The trigger checks
-- eligibility and remaining quota in the same SQLite statement that writes
-- the reservation. The AFTER INSERT trigger accounts for the reservation.
CREATE TRIGGER IF NOT EXISTS quota_reservations_before_insert
BEFORE INSERT ON quota_reservations
BEGIN
  SELECT CASE WHEN NEW.status <> 'reserved'
    THEN RAISE(ABORT, 'INVALID_RESERVATION_STATE') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM provider_controls p
    JOIN provider_quota_windows q
      ON q.provider_id = p.provider_id
    WHERE p.provider_id = NEW.provider_id
      AND q.window_id = NEW.window_id
      AND p.enabled = 1
      AND p.billing_verified = 1
      AND p.official_evidence_verified = 1
      AND p.registry_evidence_valid_until_ms IS NOT NULL
      AND p.registry_evidence_valid_until_ms > NEW.created_at_ms
      AND p.human_approved = 1
      AND p.paid_path_enabled = 0
      AND p.auto_recharge_enabled = 0
      AND p.card_required = 0
      AND p.card_present = 0
      AND p.dispatch_hold = 0
      AND p.free_status IN ('VERIFIED_FREE', 'FREE_WITH_RESTRICTIONS', 'TRIAL_ONLY')
      AND (p.free_status <> 'TRIAL_ONLY' OR (p.trial_approved = 1 AND p.trial_ends_at_ms IS NOT NULL AND p.trial_ends_at_ms > NEW.created_at_ms))
      AND (p.free_status <> 'FREE_WITH_RESTRICTIONS' OR p.restrictions_acknowledged = 1)
      AND q.quota_state = 'available'
      AND q.evidence_source IN ('provider_api', 'provider_dashboard', 'documented_limit_with_local_counter')
      AND q.evidence_checked_at_ms IS NOT NULL
      AND q.evidence_valid_until_ms IS NOT NULL
      AND q.evidence_checked_at_ms <= NEW.created_at_ms
      AND q.evidence_valid_until_ms > NEW.created_at_ms
      AND q.used_requests + q.reserved_requests < q.request_limit
      AND q.used_tokens + q.reserved_tokens + NEW.estimated_tokens <= q.token_limit
  ) THEN RAISE(ABORT, 'QUOTA_NOT_AVAILABLE') END;
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_after_insert
AFTER INSERT ON quota_reservations
BEGIN
  UPDATE provider_quota_windows
  SET reserved_requests = reserved_requests + 1,
      reserved_tokens = reserved_tokens + NEW.estimated_tokens
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

-- Successful settlement replaces the conservative reservation with actual usage.
CREATE TRIGGER IF NOT EXISTS quota_reservations_after_settle
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'settled'
BEGIN
  UPDATE provider_quota_windows
  SET reserved_requests = MAX(0, reserved_requests - 1),
      reserved_tokens = MAX(0, reserved_tokens - OLD.estimated_tokens),
      used_requests = used_requests + 1,
      used_tokens = used_tokens + NEW.actual_tokens,
      quota_state = CASE
        WHEN used_requests + 1 >= request_limit
          OR used_tokens + NEW.actual_tokens >= token_limit
        THEN 'exhausted'
        ELSE quota_state
      END
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

-- Release is allowed only when the adapter proves no request was sent.
CREATE TRIGGER IF NOT EXISTS quota_reservations_after_release
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'released'
BEGIN
  UPDATE provider_quota_windows
  SET reserved_requests = MAX(0, reserved_requests - 1),
      reserved_tokens = MAX(0, reserved_tokens - OLD.estimated_tokens)
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

-- Unknown outcomes retain the reservation conservatively and stop the provider.
CREATE TRIGGER IF NOT EXISTS quota_reservations_after_unknown
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'unknown'
BEGIN
  UPDATE provider_controls
  SET dispatch_hold = 1,
      hold_reason = 'unknown_outcome',
      updated_at_ms = COALESCE(NEW.settled_at_ms, NEW.created_at_ms)
  WHERE provider_id = NEW.provider_id;
END;
