-- Cloudflare Worker runtime catalog and safe audit records.
-- No API secret values are stored in D1; only a Worker secret binding NAME is stored.

ALTER TABLE provider_controls
  ADD COLUMN secret_binding_name TEXT;

CREATE TABLE IF NOT EXISTS provider_models (
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  roles_csv TEXT NOT NULL DEFAULT 'analysis,critique,alternative,answer',
  supports_public INTEGER NOT NULL DEFAULT 1 CHECK (supports_public IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  priority INTEGER NOT NULL DEFAULT 100,
  PRIMARY KEY (provider_id, model_id),
  FOREIGN KEY (provider_id) REFERENCES provider_controls(provider_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_models_enabled
  ON provider_models(enabled, priority, provider_id);

CREATE TABLE IF NOT EXISTS provider_audit_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'provider_pre_dispatch_failure',
    'provider_unknown_outcome',
    'provider_response_unverified',
    'provider_call_completed'
  )),
  provider_id TEXT NOT NULL,
  model_id TEXT,
  family_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  reason TEXT,
  occurred_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_audit_events_time
  ON provider_audit_events(occurred_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_provider_audit_events_provider
  ON provider_audit_events(provider_id, occurred_at_ms DESC);
