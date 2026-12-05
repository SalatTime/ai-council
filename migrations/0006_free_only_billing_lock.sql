-- Enforce the project's absolute no-paid-path policy at the database boundary.
-- The legacy table defaults are intentionally not trusted: inserts that omit
-- these fields inherit unsafe values and are rejected by this trigger.
CREATE TRIGGER IF NOT EXISTS provider_controls_free_only_insert
BEFORE INSERT ON provider_controls
WHEN NEW.paid_path_enabled <> 0
  OR NEW.auto_recharge_enabled <> 0
  OR NEW.card_required <> 0
  OR NEW.card_present <> 0
BEGIN
  SELECT RAISE(ABORT, 'PAID_BILLING_PATH_FORBIDDEN');
END;

CREATE TRIGGER IF NOT EXISTS provider_controls_free_only_update
BEFORE UPDATE OF paid_path_enabled, auto_recharge_enabled, card_required, card_present
ON provider_controls
WHEN NEW.paid_path_enabled <> 0
  OR NEW.auto_recharge_enabled <> 0
  OR NEW.card_required <> 0
  OR NEW.card_present <> 0
BEGIN
  SELECT RAISE(ABORT, 'PAID_BILLING_PATH_FORBIDDEN');
END;
