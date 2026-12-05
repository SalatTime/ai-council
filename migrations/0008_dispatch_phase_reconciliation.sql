-- Mark the instant immediately before the gateway invokes a network adapter.
-- Existing reserved rows are conservatively treated as potentially dispatched.
DROP TRIGGER IF EXISTS quota_reservations_validate_update;
ALTER TABLE quota_reservations ADD COLUMN dispatch_started_at_ms INTEGER;
UPDATE quota_reservations SET dispatch_started_at_ms=created_at_ms WHERE status='reserved';

CREATE INDEX IF NOT EXISTS idx_quota_reservations_reconciliation
ON quota_reservations(status,dispatch_started_at_ms,created_at_ms);

CREATE TRIGGER IF NOT EXISTS quota_reservations_validate_update
BEFORE UPDATE ON quota_reservations
BEGIN
  SELECT CASE WHEN OLD.status <> 'reserved' THEN RAISE(ABORT,'RESERVATION_ALREADY_TERMINAL') END;
  SELECT CASE WHEN NEW.status='reserved' AND NOT (
    OLD.dispatch_started_at_ms IS NULL AND NEW.dispatch_started_at_ms IS NOT NULL
    AND NEW.dispatch_started_at_ms >= OLD.created_at_ms
    AND NEW.reservation_id IS OLD.reservation_id AND NEW.provider_id IS OLD.provider_id
    AND NEW.window_id IS OLD.window_id AND NEW.estimated_tokens IS OLD.estimated_tokens
    AND NEW.actual_tokens IS OLD.actual_tokens AND NEW.created_at_ms IS OLD.created_at_ms
    AND NEW.settled_at_ms IS OLD.settled_at_ms AND NEW.model_id IS OLD.model_id
    AND NEW.family_id IS OLD.family_id AND NEW.input_tokens IS OLD.input_tokens
    AND NEW.output_tokens IS OLD.output_tokens AND NEW.terminal_reason IS OLD.terminal_reason
  ) THEN RAISE(ABORT,'DISPATCH_MARKER_ONLY_UPDATE_ALLOWED') END;
  SELECT CASE WHEN NEW.status NOT IN ('reserved','settled','released','unknown')
    THEN RAISE(ABORT,'INVALID_RESERVATION_TRANSITION') END;
  SELECT CASE WHEN NEW.status IN ('settled','released','unknown') AND (
    NEW.reservation_id IS NOT OLD.reservation_id OR NEW.provider_id IS NOT OLD.provider_id
    OR NEW.window_id IS NOT OLD.window_id OR NEW.estimated_tokens IS NOT OLD.estimated_tokens
    OR NEW.created_at_ms IS NOT OLD.created_at_ms
    OR NEW.dispatch_started_at_ms IS NOT OLD.dispatch_started_at_ms
    OR NEW.model_id IS NOT OLD.model_id OR NEW.family_id IS NOT OLD.family_id
  ) THEN RAISE(ABORT,'RESERVATION_IDENTITY_IMMUTABLE') END;
  SELECT CASE WHEN NEW.status IN ('settled','released','unknown') AND NEW.settled_at_ms IS NULL
    THEN RAISE(ABORT,'RESERVATION_TERMINAL_TIME_REQUIRED') END;
  SELECT CASE WHEN NEW.status='settled' AND (
    OLD.dispatch_started_at_ms IS NULL OR NEW.actual_tokens IS NULL OR NEW.actual_tokens < 0
  ) THEN RAISE(ABORT,'SETTLEMENT_REQUIRES_DISPATCH_AND_USAGE') END;
  SELECT CASE WHEN NEW.status='unknown' AND (
    OLD.dispatch_started_at_ms IS NULL OR NEW.actual_tokens IS NOT NULL
    OR NEW.input_tokens IS NOT NULL OR NEW.output_tokens IS NOT NULL
  ) THEN RAISE(ABORT,'UNKNOWN_REQUIRES_POSSIBLE_DISPATCH') END;
  SELECT CASE WHEN NEW.status='released' AND (
    NEW.actual_tokens IS NOT NULL OR NEW.input_tokens IS NOT NULL OR NEW.output_tokens IS NOT NULL
    OR NEW.terminal_reason IS NULL
    OR NEW.terminal_reason NOT IN ('adapter_confirmed_not_sent','reservation_expired_before_dispatch')
  ) THEN RAISE(ABORT,'RELEASE_REQUIRES_CONFIRMED_NOT_SENT') END;
  SELECT CASE WHEN NEW.status='released' AND OLD.dispatch_started_at_ms IS NOT NULL
    AND NEW.terminal_reason <> 'adapter_confirmed_not_sent'
    THEN RAISE(ABORT,'DISPATCHED_RESERVATION_REQUIRES_ADAPTER_NOT_SENT_PROOF') END;
  SELECT CASE WHEN NEW.status='released' AND OLD.dispatch_started_at_ms IS NULL
    AND NEW.terminal_reason NOT IN ('adapter_confirmed_not_sent','reservation_expired_before_dispatch')
    THEN RAISE(ABORT,'INVALID_PRE_DISPATCH_RELEASE_REASON') END;
END;

DROP TRIGGER IF EXISTS quota_reservations_validate_unknown_reason;
CREATE TRIGGER quota_reservations_validate_unknown_reason
BEFORE UPDATE OF status ON quota_reservations
WHEN OLD.status='reserved' AND NEW.status='unknown'
  AND (NEW.terminal_reason IS NULL OR NEW.terminal_reason NOT IN (
    'unknown_outcome','usage_or_identity_unverified','quota_settlement_failed','dispatch_timeout_unknown'
  ))
BEGIN SELECT RAISE(ABORT,'UNKNOWN_OUTCOME_REASON_REQUIRED'); END;

DROP TRIGGER IF EXISTS quota_reservations_after_release_audit;
CREATE TRIGGER quota_reservations_after_release_audit
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status='reserved' AND NEW.status='released'
BEGIN
  INSERT INTO provider_audit_events(event_id,event_type,provider_id,model_id,family_id,reason,occurred_at_ms)
  VALUES (
    'quota-reservation:' || NEW.reservation_id || ':released',
    'provider_pre_dispatch_failure',NEW.provider_id,NEW.model_id,NEW.family_id,
    NEW.terminal_reason,NEW.settled_at_ms
  );
END;
