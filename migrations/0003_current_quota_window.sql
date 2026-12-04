-- Current quota-window timestamps prevent using an old daily window after reset.
ALTER TABLE provider_quota_windows
  ADD COLUMN window_starts_at_ms INTEGER;

ALTER TABLE provider_quota_windows
  ADD COLUMN window_ends_at_ms INTEGER;

CREATE TRIGGER IF NOT EXISTS quota_reservations_current_window
BEFORE INSERT ON quota_reservations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM provider_quota_windows q
    WHERE q.provider_id = NEW.provider_id
      AND q.window_id = NEW.window_id
      AND q.window_starts_at_ms IS NOT NULL
      AND q.window_ends_at_ms IS NOT NULL
      AND q.window_starts_at_ms <= NEW.created_at_ms
      AND q.window_ends_at_ms > NEW.created_at_ms
  ) THEN RAISE(ABORT, 'QUOTA_WINDOW_NOT_CURRENT') END;
END;
