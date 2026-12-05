-- Preserve verified actual usage, but atomically hold the provider when it
-- exceeds the conservative reservation. The existing settlement trigger still
-- records actual tokens; this trigger prevents any subsequent reservation.
CREATE TRIGGER IF NOT EXISTS quota_reservations_after_settle_overrun
AFTER UPDATE OF status ON quota_reservations
WHEN OLD.status = 'reserved'
  AND NEW.status = 'settled'
  AND NEW.actual_tokens IS NOT NULL
  AND NEW.actual_tokens > OLD.estimated_tokens
BEGIN
  UPDATE provider_controls
  SET dispatch_hold = 1,
      hold_reason = 'usage_exceeded_reservation',
      updated_at_ms = COALESCE(NEW.settled_at_ms, NEW.created_at_ms)
  WHERE provider_id = NEW.provider_id;
END;
