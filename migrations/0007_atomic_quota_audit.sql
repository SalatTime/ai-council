-- Atomically preserve model identity, actual usage and terminal audit.
-- A pending reservation blocks all dispatches for this provider, even across
-- quota-window resets, until it is reconciled.
ALTER TABLE quota_reservations ADD COLUMN model_id TEXT;
ALTER TABLE quota_reservations ADD COLUMN family_id TEXT;
ALTER TABLE quota_reservations ADD COLUMN input_tokens INTEGER;
ALTER TABLE quota_reservations ADD COLUMN output_tokens INTEGER;
ALTER TABLE quota_reservations ADD COLUMN terminal_reason TEXT;

CREATE TRIGGER IF NOT EXISTS quota_reservations_no_parallel_pending
BEFORE INSERT ON quota_reservations
WHEN EXISTS (
  SELECT 1 FROM quota_reservations existing
  WHERE existing.provider_id = NEW.provider_id
    AND existing.status = 'reserved'
)
BEGIN
  SELECT RAISE(ABORT, 'QUOTA_RESERVATION_PENDING_RECONCILIATION');
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_require_model_identity
BEFORE INSERT ON quota_reservations
WHEN NEW.model_id IS NULL OR length(trim(NEW.model_id)) = 0 OR length(NEW.model_id) > 256
  OR NEW.family_id IS NULL OR length(trim(NEW.family_id)) = 0 OR length(NEW.family_id) > 128
BEGIN
  SELECT RAISE(ABORT, 'RESERVATION_MODEL_IDENTITY_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_model_identity_immutable
BEFORE UPDATE OF model_id, family_id ON quota_reservations
WHEN NEW.model_id IS NOT OLD.model_id OR NEW.family_id IS NOT OLD.family_id
BEGIN
  SELECT RAISE(ABORT, 'RESERVATION_MODEL_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_validate_settlement_audit
BEFORE UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'settled'
BEGIN
  SELECT CASE WHEN NEW.model_id IS NULL OR NEW.family_id IS NULL
    THEN RAISE(ABORT, 'SETTLEMENT_MODEL_IDENTITY_REQUIRED') END;
  SELECT CASE WHEN NEW.actual_tokens IS NULL OR NEW.input_tokens IS NULL OR NEW.output_tokens IS NULL
    OR NEW.input_tokens < 0 OR NEW.output_tokens < 0
    OR NEW.actual_tokens <> NEW.input_tokens + NEW.output_tokens
    THEN RAISE(ABORT, 'SETTLEMENT_USAGE_BREAKDOWN_REQUIRED') END;
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_validate_unknown_reason
BEFORE UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'unknown'
  AND (NEW.terminal_reason IS NULL OR NEW.terminal_reason NOT IN (
    'unknown_outcome', 'usage_or_identity_unverified', 'quota_settlement_failed'
  ))
BEGIN
  SELECT RAISE(ABORT, 'UNKNOWN_OUTCOME_REASON_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_after_settle_audit
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'settled'
BEGIN
  INSERT INTO provider_audit_events (
    event_id, event_type, provider_id, model_id, family_id,
    input_tokens, output_tokens, reason, occurred_at_ms
  ) VALUES (
    'quota-reservation:' || NEW.reservation_id || ':settled',
    'provider_call_completed', NEW.provider_id, NEW.model_id, NEW.family_id,
    NEW.input_tokens, NEW.output_tokens, 'quota_settlement', NEW.settled_at_ms
  );
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_after_unknown_audit
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'unknown'
BEGIN
  INSERT INTO provider_audit_events (
    event_id, event_type, provider_id, model_id, family_id, reason, occurred_at_ms
  ) VALUES (
    'quota-reservation:' || NEW.reservation_id || ':unknown',
    CASE WHEN NEW.terminal_reason = 'usage_or_identity_unverified'
      THEN 'provider_response_unverified' ELSE 'provider_unknown_outcome' END,
    NEW.provider_id, NEW.model_id, NEW.family_id, NEW.terminal_reason, NEW.settled_at_ms
  );
END;

CREATE TRIGGER IF NOT EXISTS quota_reservations_after_release_audit
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved' AND NEW.status = 'released'
BEGIN
  INSERT INTO provider_audit_events (
    event_id, event_type, provider_id, model_id, family_id, reason, occurred_at_ms
  ) VALUES (
    'quota-reservation:' || NEW.reservation_id || ':released',
    'provider_pre_dispatch_failure', NEW.provider_id, NEW.model_id, NEW.family_id,
    'adapter_confirmed_not_sent', NEW.settled_at_ms
  );
END;
