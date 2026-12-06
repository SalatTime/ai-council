-- Add explicit quota units without changing legacy token-window meaning.
-- Existing rows are backfilled as quota_unit='tokens'. No live providers are enabled.

ALTER TABLE provider_quota_windows
  ADD COLUMN quota_unit TEXT NOT NULL DEFAULT 'tokens'
  CHECK (quota_unit IN ('tokens', 'micro_neurons'));
ALTER TABLE provider_quota_windows
  ADD COLUMN unit_limit INTEGER NOT NULL DEFAULT 0 CHECK (unit_limit >= 0);
ALTER TABLE provider_quota_windows
  ADD COLUMN used_units INTEGER NOT NULL DEFAULT 0 CHECK (used_units >= 0);
ALTER TABLE provider_quota_windows
  ADD COLUMN reserved_units INTEGER NOT NULL DEFAULT 0 CHECK (reserved_units >= 0);

UPDATE provider_quota_windows
SET unit_limit = token_limit,
    used_units = used_tokens,
    reserved_units = reserved_tokens,
    quota_unit = 'tokens';

CREATE TRIGGER IF NOT EXISTS provider_quota_windows_token_insert_sync
AFTER INSERT ON provider_quota_windows
WHEN NEW.quota_unit = 'tokens'
BEGIN
  UPDATE provider_quota_windows
  SET unit_limit = NEW.token_limit,
      used_units = NEW.used_tokens,
      reserved_units = NEW.reserved_tokens
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

CREATE TRIGGER IF NOT EXISTS provider_quota_windows_token_counter_sync
AFTER UPDATE OF token_limit, used_tokens, reserved_tokens ON provider_quota_windows
WHEN NEW.quota_unit = 'tokens'
BEGIN
  UPDATE provider_quota_windows
  SET unit_limit = NEW.token_limit,
      used_units = NEW.used_tokens,
      reserved_units = NEW.reserved_tokens
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

CREATE TRIGGER IF NOT EXISTS provider_quota_windows_neuron_limit_required_insert
BEFORE INSERT ON provider_quota_windows
WHEN NEW.quota_unit = 'micro_neurons' AND NEW.unit_limit <= 0
BEGIN
  SELECT RAISE(ABORT, 'RESOURCE_UNIT_LIMIT_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS provider_quota_windows_neuron_limit_required_update
BEFORE UPDATE OF quota_unit, unit_limit ON provider_quota_windows
WHEN NEW.quota_unit = 'micro_neurons' AND NEW.unit_limit <= 0
BEGIN
  SELECT RAISE(ABORT, 'RESOURCE_UNIT_LIMIT_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS provider_quota_windows_unit_immutable
BEFORE UPDATE OF quota_unit ON provider_quota_windows
WHEN NEW.quota_unit IS NOT OLD.quota_unit
BEGIN
  SELECT RAISE(ABORT, 'QUOTA_WINDOW_UNIT_IMMUTABLE');
END;

ALTER TABLE quota_reservations
  ADD COLUMN quota_unit TEXT NOT NULL DEFAULT 'tokens'
  CHECK (quota_unit IN ('tokens', 'micro_neurons'));
ALTER TABLE quota_reservations
  ADD COLUMN estimated_units INTEGER
  CHECK (estimated_units IS NULL OR estimated_units > 0);
ALTER TABLE quota_reservations
  ADD COLUMN actual_units INTEGER
  CHECK (actual_units IS NULL OR actual_units >= 0);
ALTER TABLE quota_reservations
  ADD COLUMN input_units_per_token INTEGER NOT NULL DEFAULT 1
  CHECK (input_units_per_token > 0);
ALTER TABLE quota_reservations
  ADD COLUMN output_units_per_token INTEGER NOT NULL DEFAULT 1
  CHECK (output_units_per_token > 0);

-- The 0008 lifecycle trigger rejects updates to terminal reservations and
-- restricts reserved rows to the dispatch-marker transition. Suspend it only
-- for this data backfill; the unit-aware lifecycle trigger is recreated below.
DROP TRIGGER IF EXISTS quota_reservations_validate_update;

UPDATE quota_reservations
SET quota_unit = 'tokens',
    estimated_units = estimated_tokens,
    actual_units = actual_tokens,
    input_units_per_token = 1,
    output_units_per_token = 1;

ALTER TABLE provider_models
  ADD COLUMN quota_unit TEXT NOT NULL DEFAULT 'tokens'
  CHECK (quota_unit IN ('tokens', 'micro_neurons'));
ALTER TABLE provider_models
  ADD COLUMN input_units_per_token INTEGER;
ALTER TABLE provider_models
  ADD COLUMN output_units_per_token INTEGER;

CREATE TRIGGER IF NOT EXISTS provider_models_neuron_rates_insert
BEFORE INSERT ON provider_models
WHEN NEW.quota_unit = 'micro_neurons'
  AND (
    NEW.input_units_per_token IS NULL OR NEW.input_units_per_token <= 0
    OR NEW.output_units_per_token IS NULL OR NEW.output_units_per_token <= 0
  )
BEGIN
  SELECT RAISE(ABORT, 'RESOURCE_UNIT_RATES_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS provider_models_neuron_rates_update
BEFORE UPDATE OF quota_unit, input_units_per_token, output_units_per_token
ON provider_models
WHEN NEW.quota_unit = 'micro_neurons'
  AND (
    NEW.input_units_per_token IS NULL OR NEW.input_units_per_token <= 0
    OR NEW.output_units_per_token IS NULL OR NEW.output_units_per_token <= 0
  )
BEGIN
  SELECT RAISE(ABORT, 'RESOURCE_UNIT_RATES_REQUIRED');
END;

DROP TRIGGER IF EXISTS quota_reservations_before_insert;
CREATE TRIGGER quota_reservations_before_insert
BEFORE INSERT ON quota_reservations
BEGIN
  SELECT CASE WHEN NEW.status <> 'reserved'
    THEN RAISE(ABORT, 'INVALID_RESERVATION_STATE') END;
  SELECT CASE WHEN NEW.quota_unit NOT IN ('tokens', 'micro_neurons')
    THEN RAISE(ABORT, 'INVALID_QUOTA_UNIT') END;
  SELECT CASE WHEN NEW.quota_unit = 'micro_neurons'
    AND (NEW.estimated_units IS NULL OR NEW.estimated_units <= 0)
    THEN RAISE(ABORT, 'RESOURCE_UNIT_ESTIMATE_REQUIRED') END;
  SELECT CASE WHEN NEW.quota_unit = 'tokens'
    AND NEW.estimated_units IS NOT NULL
    AND NEW.estimated_units <> NEW.estimated_tokens
    THEN RAISE(ABORT, 'TOKEN_UNIT_ESTIMATE_MISMATCH') END;
  SELECT CASE WHEN NEW.quota_unit = 'micro_neurons' AND (
    NEW.input_units_per_token <= 0 OR NEW.output_units_per_token <= 0
    OR NOT EXISTS (
      SELECT 1 FROM provider_models m
      WHERE m.provider_id = NEW.provider_id
        AND m.model_id = NEW.model_id
        AND m.quota_unit = 'micro_neurons'
        AND m.input_units_per_token = NEW.input_units_per_token
        AND m.output_units_per_token = NEW.output_units_per_token
    )
  ) THEN RAISE(ABORT, 'RESERVATION_RESOURCE_RATES_UNVERIFIED') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM provider_controls p
    JOIN provider_quota_windows q
      ON q.provider_id = p.provider_id
    WHERE p.provider_id = NEW.provider_id
      AND q.window_id = NEW.window_id
      AND q.quota_unit = NEW.quota_unit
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
      AND (
        p.free_status <> 'TRIAL_ONLY'
        OR (
          p.trial_approved = 1
          AND p.trial_ends_at_ms IS NOT NULL
          AND p.trial_ends_at_ms > NEW.created_at_ms
        )
      )
      AND (
        p.free_status <> 'FREE_WITH_RESTRICTIONS'
        OR p.restrictions_acknowledged = 1
      )
      AND q.quota_state = 'available'
      AND q.evidence_source IN (
        'provider_api', 'provider_dashboard', 'documented_limit_with_local_counter'
      )
      AND q.evidence_checked_at_ms IS NOT NULL
      AND q.evidence_valid_until_ms IS NOT NULL
      AND q.evidence_checked_at_ms <= NEW.created_at_ms
      AND q.evidence_valid_until_ms > NEW.created_at_ms
      AND q.used_requests + q.reserved_requests < q.request_limit
      AND q.used_units + q.reserved_units +
        CASE
          WHEN NEW.quota_unit = 'tokens'
            THEN COALESCE(NEW.estimated_units, NEW.estimated_tokens)
          ELSE NEW.estimated_units
        END <= q.unit_limit
  ) THEN RAISE(ABORT, 'QUOTA_NOT_AVAILABLE') END;
END;

DROP TRIGGER IF EXISTS quota_reservations_after_insert;
CREATE TRIGGER quota_reservations_after_insert
AFTER INSERT ON quota_reservations
BEGIN
  UPDATE provider_quota_windows
  SET reserved_requests = reserved_requests + 1,
      reserved_tokens = reserved_tokens + NEW.estimated_tokens,
      reserved_units = reserved_units +
        CASE
          WHEN NEW.quota_unit = 'tokens'
            THEN COALESCE(NEW.estimated_units, NEW.estimated_tokens)
          ELSE NEW.estimated_units
        END
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

DROP TRIGGER IF EXISTS quota_reservations_after_settle;
CREATE TRIGGER quota_reservations_after_settle
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'settled'
BEGIN
  UPDATE provider_quota_windows
  SET reserved_requests = MAX(0, reserved_requests - 1),
      reserved_tokens = MAX(0, reserved_tokens - OLD.estimated_tokens),
      reserved_units = MAX(
        0,
        reserved_units -
          CASE
            WHEN OLD.quota_unit = 'tokens'
              THEN COALESCE(OLD.estimated_units, OLD.estimated_tokens)
            ELSE OLD.estimated_units
          END
      ),
      used_requests = used_requests + 1,
      used_tokens = used_tokens + NEW.actual_tokens,
      used_units = used_units +
        CASE
          WHEN NEW.quota_unit = 'tokens'
            THEN COALESCE(NEW.actual_units, NEW.actual_tokens)
          ELSE NEW.actual_units
        END,
      quota_state = CASE
        WHEN used_requests + 1 >= request_limit
          OR used_units +
            CASE
              WHEN NEW.quota_unit = 'tokens'
                THEN COALESCE(NEW.actual_units, NEW.actual_tokens)
              ELSE NEW.actual_units
            END >= unit_limit
        THEN 'exhausted'
        ELSE quota_state
      END
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

DROP TRIGGER IF EXISTS quota_reservations_after_release;
CREATE TRIGGER quota_reservations_after_release
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'released'
BEGIN
  UPDATE provider_quota_windows
  SET reserved_requests = MAX(0, reserved_requests - 1),
      reserved_tokens = MAX(0, reserved_tokens - OLD.estimated_tokens),
      reserved_units = MAX(
        0,
        reserved_units -
          CASE
            WHEN OLD.quota_unit = 'tokens'
              THEN COALESCE(OLD.estimated_units, OLD.estimated_tokens)
            ELSE OLD.estimated_units
          END
      )
  WHERE provider_id = NEW.provider_id AND window_id = NEW.window_id;
END;

-- Keep all quota-unit identity and estimates immutable after reservation.
CREATE TRIGGER quota_reservations_validate_update
BEFORE UPDATE ON quota_reservations
BEGIN
  SELECT CASE WHEN OLD.status <> 'reserved'
    THEN RAISE(ABORT, 'RESERVATION_ALREADY_TERMINAL') END;

  SELECT CASE WHEN NEW.status = 'reserved' AND NOT (
    OLD.dispatch_started_at_ms IS NULL
    AND NEW.dispatch_started_at_ms IS NOT NULL
    AND NEW.dispatch_started_at_ms >= OLD.created_at_ms
    AND NEW.reservation_id IS OLD.reservation_id
    AND NEW.provider_id IS OLD.provider_id
    AND NEW.window_id IS OLD.window_id
    AND NEW.estimated_tokens IS OLD.estimated_tokens
    AND NEW.status IS OLD.status
    AND NEW.actual_tokens IS OLD.actual_tokens
    AND NEW.created_at_ms IS OLD.created_at_ms
    AND NEW.settled_at_ms IS OLD.settled_at_ms
    AND NEW.model_id IS OLD.model_id
    AND NEW.family_id IS OLD.family_id
    AND NEW.input_tokens IS OLD.input_tokens
    AND NEW.output_tokens IS OLD.output_tokens
    AND NEW.terminal_reason IS OLD.terminal_reason
    AND NEW.quota_unit IS OLD.quota_unit
    AND NEW.estimated_units IS OLD.estimated_units
    AND NEW.actual_units IS OLD.actual_units
    AND NEW.input_units_per_token IS OLD.input_units_per_token
    AND NEW.output_units_per_token IS OLD.output_units_per_token
  ) THEN RAISE(ABORT, 'DISPATCH_MARKER_ONLY_UPDATE_ALLOWED') END;

  SELECT CASE WHEN NEW.status NOT IN ('reserved', 'settled', 'released', 'unknown')
    THEN RAISE(ABORT, 'INVALID_RESERVATION_TRANSITION') END;

  SELECT CASE WHEN NEW.status IN ('settled', 'released', 'unknown') AND (
    NEW.reservation_id IS NOT OLD.reservation_id
    OR NEW.provider_id IS NOT OLD.provider_id
    OR NEW.window_id IS NOT OLD.window_id
    OR NEW.estimated_tokens IS NOT OLD.estimated_tokens
    OR NEW.created_at_ms IS NOT OLD.created_at_ms
    OR NEW.dispatch_started_at_ms IS NOT OLD.dispatch_started_at_ms
    OR NEW.model_id IS NOT OLD.model_id
    OR NEW.family_id IS NOT OLD.family_id
    OR NEW.quota_unit IS NOT OLD.quota_unit
    OR NEW.estimated_units IS NOT OLD.estimated_units
    OR NEW.input_units_per_token IS NOT OLD.input_units_per_token
    OR NEW.output_units_per_token IS NOT OLD.output_units_per_token
  ) THEN RAISE(ABORT, 'RESERVATION_IDENTITY_IMMUTABLE') END;

  SELECT CASE WHEN NEW.status IN ('settled', 'released', 'unknown')
    AND NEW.settled_at_ms IS NULL
    THEN RAISE(ABORT, 'RESERVATION_TERMINAL_TIME_REQUIRED') END;

  SELECT CASE WHEN NEW.status = 'settled' AND (
    OLD.dispatch_started_at_ms IS NULL
    OR NEW.actual_tokens IS NULL
    OR NEW.actual_tokens < 0
    OR (
      NEW.quota_unit = 'micro_neurons'
      AND (NEW.actual_units IS NULL OR NEW.actual_units < 0)
    )
    OR (
      NEW.quota_unit = 'tokens'
      AND NEW.actual_units IS NOT NULL
      AND NEW.actual_units <> NEW.actual_tokens
    )
  ) THEN RAISE(ABORT, 'SETTLEMENT_REQUIRES_DISPATCH_AND_USAGE') END;

  SELECT CASE WHEN NEW.status = 'unknown' AND (
    OLD.dispatch_started_at_ms IS NULL
    OR NEW.actual_tokens IS NOT NULL
    OR NEW.input_tokens IS NOT NULL
    OR NEW.output_tokens IS NOT NULL
    OR NEW.actual_units IS NOT NULL
  ) THEN RAISE(ABORT, 'UNKNOWN_REQUIRES_POSSIBLE_DISPATCH') END;

  SELECT CASE WHEN NEW.status = 'released' AND (
    NEW.actual_tokens IS NOT NULL
    OR NEW.input_tokens IS NOT NULL
    OR NEW.output_tokens IS NOT NULL
    OR NEW.actual_units IS NOT NULL
    OR NEW.terminal_reason IS NULL
    OR NEW.terminal_reason NOT IN (
      'adapter_confirmed_not_sent', 'reservation_expired_before_dispatch'
    )
  ) THEN RAISE(ABORT, 'RELEASE_REQUIRES_CONFIRMED_NOT_SENT') END;

  SELECT CASE WHEN NEW.status = 'released' AND OLD.dispatch_started_at_ms IS NOT NULL
    THEN RAISE(ABORT, 'DISPATCHED_RESERVATION_CANNOT_BE_RELEASED') END;

  SELECT CASE WHEN NEW.status = 'released' AND OLD.dispatch_started_at_ms IS NULL
    AND NEW.terminal_reason NOT IN (
      'adapter_confirmed_not_sent', 'reservation_expired_before_dispatch'
    )
    THEN RAISE(ABORT, 'INVALID_PRE_DISPATCH_RELEASE_REASON') END;
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_validate_unit_settlement
BEFORE UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'settled'
  AND NEW.quota_unit = 'micro_neurons'
  AND (
    NEW.actual_units IS NULL
    OR NEW.input_tokens IS NULL
    OR NEW.output_tokens IS NULL
    OR NEW.actual_units <>
      NEW.input_tokens * OLD.input_units_per_token +
      NEW.output_tokens * OLD.output_units_per_token
  )
BEGIN
  SELECT RAISE(ABORT, 'RESOURCE_UNIT_ACTUAL_USAGE_MISMATCH');
END;

-- The legacy token overrun trigger is narrowed to token windows so its
-- reason cannot race the distinct Neuron-resource overrun signal.
DROP TRIGGER IF EXISTS quota_reservations_after_settle_overrun;
CREATE TRIGGER quota_reservations_after_settle_overrun
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved'
  AND NEW.status = 'settled'
  AND NEW.quota_unit = 'tokens'
  AND NEW.actual_tokens IS NOT NULL
  AND NEW.actual_tokens > OLD.estimated_tokens
BEGIN
  UPDATE provider_controls
  SET dispatch_hold = 1,
      hold_reason = 'usage_exceeded_reservation',
      updated_at_ms = COALESCE(NEW.settled_at_ms, NEW.created_at_ms)
  WHERE provider_id = NEW.provider_id;
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_after_unit_overrun
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'settled'
  AND NEW.quota_unit = 'micro_neurons'
  AND NEW.actual_units > OLD.estimated_units
BEGIN
  UPDATE provider_controls
  SET dispatch_hold = 1,
      hold_reason = 'resource_usage_exceeded_reservation',
      updated_at_ms = NEW.settled_at_ms
  WHERE provider_id = NEW.provider_id;
END;
