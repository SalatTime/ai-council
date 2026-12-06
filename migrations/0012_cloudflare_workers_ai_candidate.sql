-- Seed Cloudflare Workers AI as a quarantined, disabled provider candidate.
-- This is metadata preparation only. It does not activate the provider, create
-- a quota window, verify billing, record human approval, or permit dispatch.
-- Re-running this migration is safe: both inserts are INSERT OR IGNORE.
--
-- No API key or secret binding is stored. Workers AI uses the native Worker
-- AI binding (auth_mode = 'cloudflare_ai_binding').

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
  'cloudflare-workers-ai',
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
  'owner_billing_account_verification_and_free_quota_setup_required',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  NULL,
  0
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
  input_units_per_token,
  output_units_per_token,
  auth_mode,
  privacy_mode
) VALUES (
  'cloudflare-workers-ai',
  '@cf/zai-org/glm-4.7-flash',
  'zai',
  'cloudflare-workers-ai',
  'analysis,critique,alternative,answer',
  1,
  0,
  200,
  'micro_neurons',
  5500,
  36400,
  'cloudflare_ai_binding',
  'standard'
);
