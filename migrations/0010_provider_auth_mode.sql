-- Cloudflare Workers AI uses a native Worker binding, not a vendor API key.
-- Existing providers remain on api_key auth mode by default.
ALTER TABLE provider_models
  ADD COLUMN auth_mode TEXT NOT NULL DEFAULT 'api_key'
  CHECK (auth_mode IN ('api_key', 'cloudflare_ai_binding'));

CREATE TRIGGER IF NOT EXISTS provider_models_auth_mode_insert
BEFORE INSERT ON provider_models
WHEN (NEW.auth_mode = 'cloudflare_ai_binding' AND NEW.adapter_id <> 'cloudflare-workers-ai')
  OR (NEW.auth_mode = 'api_key' AND NEW.adapter_id = 'cloudflare-workers-ai')
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_AUTH_MODE_ADAPTER_MISMATCH');
END;

CREATE TRIGGER IF NOT EXISTS provider_models_auth_mode_update
BEFORE UPDATE OF auth_mode, adapter_id ON provider_models
WHEN (NEW.auth_mode = 'cloudflare_ai_binding' AND NEW.adapter_id <> 'cloudflare-workers-ai')
  OR (NEW.auth_mode = 'api_key' AND NEW.adapter_id = 'cloudflare-workers-ai')
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_AUTH_MODE_ADAPTER_MISMATCH');
END;
