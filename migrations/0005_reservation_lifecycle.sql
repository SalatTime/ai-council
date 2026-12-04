-- Enforce a one-way, immutable quota reservation lifecycle.
-- A reservation can only move once from reserved to a terminal state.
CREATE TRIGGER IF NOT EXISTS quota_reservations_validate_update
BEFORE UPDATE ON quota_reservations
BEGIN
  SELECT CASE WHEN OLD.status <> 'reserved'
    THEN RAISE(ABORT, 'RESERVATION_ALREADY_TERMINAL') END;

  SELECT CASE WHEN NEW.status NOT IN ('settled', 'released', 'unknown')
    THEN RAISE(ABORT, 'INVALID_RESERVATION_TRANSITION') END;

  SELECT CASE WHEN
    NEW.reservation_id IS NOT OLD.reservation_id
    OR NEW.provider_id IS NOT OLD.provider_id
    OR NEW.window_id IS NOT OLD.window_id
    OR NEW.estimated_tokens IS NOT OLD.estimated_tokens
    OR NEW.created_at_ms IS NOT OLD.created_at_ms
    THEN RAISE(ABORT, 'RESERVATION_IDENTITY_IMMUTABLE') END;

  SELECT CASE WHEN NEW.settled_at_ms IS NULL
    THEN RAISE(ABORT, 'RESERVATION_TERMINAL_TIME_REQUIRED') END;

  SELECT CASE WHEN NEW.status = 'settled'
    AND (NEW.actual_tokens IS NULL OR NEW.actual_tokens < 0)
    THEN RAISE(ABORT, 'ACTUAL_USAGE_REQUIRED') END;

  SELECT CASE WHEN NEW.status IN ('released', 'unknown')
    AND NEW.actual_tokens IS NOT NULL
    THEN RAISE(ABORT, 'ACTUAL_USAGE_NOT_SETTLED') END;
END;
