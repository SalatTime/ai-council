-- The user explicitly authorized a narrowly scoped emergency exception:
-- only a minimized public web-search query may be sent through Groq's browser
-- search tool, which is powered by Exa. Exa's direct API policy allows query
-- data to be used for improvement/training, but excludes processor data for
-- business customers; Groq's applicable processor terms are not public/verified.
-- Never send full prompts, secrets,
-- personal data, sensitive data, or confidential project material.
--
-- This migration records the exception but leaves Groq fully quarantined:
-- disabled, unapproved, billing-unverified, held, and without a quota window.
-- No API key value is stored here.

ALTER TABLE provider_controls
  ADD COLUMN privacy_exception_acknowledged INTEGER NOT NULL DEFAULT 0
  CHECK (privacy_exception_acknowledged IN (0, 1));

ALTER TABLE provider_models
  ADD COLUMN privacy_mode TEXT NOT NULL DEFAULT 'standard'
  CHECK (privacy_mode IN ('standard', 'emergency_public_query_only'));

INSERT OR IGNORE INTO provider_controls (
  provider_id,
  free_status,
  enabled,
  billing_verified,
  official_evidence_verified,
  registry_evidence_valid_until_ms,
  human_approved,
  trial_approved,
  trial_ends_at_ms,
  restrictions_acknowledged,
  paid_path_enabled,
  auto_recharge_enabled,
  card_required,
  card_present,
  dispatch_hold,
  hold_reason,
  updated_at_ms,
  secret_binding_name,
  privacy_exception_acknowledged
) VALUES (
  'groq',
  'BILLING_RISK',
  0,
  0,
  0,
  NULL,
  0,
  0,
  NULL,
  0,
  0,
  0,
  0,
  0,
  1,
  'groq_free_quota_and_account_billing_unverified',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  'GROQ_API_KEY',
  1
);

INSERT OR IGNORE INTO provider_models (
  provider_id,
  model_id,
  family_id,
  adapter_id,
  roles_csv,
  supports_public,
  enabled,
  priority,
  quota_unit,
  auth_mode,
  privacy_mode
) VALUES (
  'groq',
  'openai/gpt-oss-20b',
  'openai-gpt-oss-20b',
  'groq-chat-completions',
  'analysis,critique,alternative,answer,search',
  1,
  0,
  100,
  'tokens',
  'api_key',
  'emergency_public_query_only'
);
