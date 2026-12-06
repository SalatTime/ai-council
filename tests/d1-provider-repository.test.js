import test from "node:test";
import assert from "node:assert/strict";
import {
  D1AuditLogger,
  D1ProviderRepository,
  D1SecretStore,
} from "../src/d1-provider-repository.js";
import { checkDispatchEligibility } from "../src/free-only-guard.js";

class FakeStatement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
    this.values = [];
  }
  bind(...values) { this.values = values; return this; }
  async all() {
    this.database.last = { sql: this.sql, values: this.values };
    return { results: this.database.rows || [] };
  }
  async first() {
    this.database.last = { sql: this.sql, values: this.values };
    return this.database.row ?? null;
  }
  async run() {
    this.database.last = { sql: this.sql, values: this.values };
    return { success: true };
  }
}
class FakeD1 {
  prepare(sql) { return new FakeStatement(this, sql); }
}

const NOW = Date.parse("2026-12-04T20:00:00.000Z");

test("candidate selection is server-filtered by role, verified free state and current quota", async () => {
  const db = new FakeD1();
  db.rows = [{
    providerId: "groq-account",
    adapterId: "openai-compatible",
    authMode: "api_key",
    modelId: "openai/gpt-oss-120b",
    familyId: "openai",
    windowId: "day-2026-12-04",
  }];
  const repo = new D1ProviderRepository(db);
  const candidates = await repo.selectCandidates({
    role: "analysis",
    dataClassification: "PUBLIC",
    now: NOW,
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].familyId, "openai");
  assert.equal(candidates[0].authMode, "api_key");
  assert.match(db.last.sql, /p\.human_approved = 1/);
  assert.match(db.last.sql, /p\.paid_path_enabled = 0/);
  assert.match(db.last.sql, /p\.auto_recharge_enabled = 0/);
  assert.match(db.last.sql, /q\.evidence_valid_until_ms > \?/);
  assert.match(db.last.sql, /q\.reserved_requests = 0/);
  assert.match(db.last.sql, /pending\.provider_id = m\.provider_id/);
  assert.match(db.last.sql, /pending\.status = 'reserved'/);
  assert.match(db.last.sql, /q\.used_requests \+ q\.reserved_requests < q\.request_limit/);
  assert.match(db.last.sql, /q\.quota_unit = m\.quota_unit/);
  assert.match(db.last.sql, /q\.used_units \+ q\.reserved_units < q\.unit_limit/);
  assert.equal(candidates[0].quotaUnit, "tokens");
  assert.equal(candidates[0].inputUnitsPerToken, 1);
  assert.deepEqual(db.last.values.slice(0, 7), ["PUBLIC", "PUBLIC", "analysis", "analysis", NOW, NOW, NOW]);
});

test("candidate selection rejects non-public data and unknown roles", async () => {
  const repo = new D1ProviderRepository(new FakeD1());
  await assert.rejects(
    repo.selectCandidates({ role: "root", dataClassification: "PUBLIC", now: NOW }),
    /Invalid candidate selection input/,
  );
  await assert.rejects(
    repo.selectCandidates({ role: "analysis", dataClassification: "CONFIDENTIAL", now: NOW }),
    /Invalid candidate selection input/,
  );
});

test("emergency search candidates require the explicit public-query exception flag", async () => {
  const db = new FakeD1();
  db.rows = [{
    providerId: "groq",
    adapterId: "groq-chat-completions",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    familyId: "openai-gpt-oss-20b",
    privacyMode: "emergency_public_query_only",
    windowId: "groq-free-quota-window",
  }];
  const repo = new D1ProviderRepository(db);
  const candidates = await repo.selectCandidates({
    role: "search",
    dataClassification: "PUBLIC_SEARCH_QUERY",
    now: NOW,
  });
  assert.equal(candidates[0].adapterId, "groq-chat-completions");
  assert.equal(candidates[0].privacyMode, "emergency_public_query_only");
  assert.match(db.last.sql, /p\.privacy_exception_acknowledged = 1/);
  assert.match(db.last.sql, /ORDER BY CASE WHEN m\.privacy_mode/);
  assert.deepEqual(db.last.values.slice(0, 4), [
    "PUBLIC_SEARCH_QUERY", "PUBLIC_SEARCH_QUERY", "search", "search",
  ]);
});

test("Groq emergency privacy mode does not block its standard public reasoning roles", async () => {
  const db = new FakeD1();
  db.rows = [{
    providerId: "groq",
    adapterId: "groq-chat-completions",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    familyId: "openai-gpt-oss-20b",
    privacyMode: "emergency_public_query_only",
    windowId: "groq-free-quota-window",
  }];
  const repo = new D1ProviderRepository(db);
  const candidates = await repo.selectCandidates({
    role: "analysis",
    dataClassification: "PUBLIC",
    now: NOW,
  });
  assert.equal(candidates[0].providerId, "groq");
  assert.equal(candidates[0].privacyMode, "emergency_public_query_only");
  assert.match(db.last.sql, /\? = 'PUBLIC' AND m\.supports_public = 1/);
});

test("provider snapshot maps storage state into the free-only dispatch guard", async () => {
  const db = new FakeD1();
  db.row = {
    provider_id: "groq-account",
    free_status: "VERIFIED_FREE",
    enabled: 1,
    billing_verified: 1,
    official_evidence_verified: 1,
    registry_evidence_valid_until_ms: NOW + 7 * 86_400_000,
    human_approved: 1,
    trial_approved: 0,
    trial_ends_at_ms: null,
    restrictions_acknowledged: 0,
    paid_path_enabled: 0,
    auto_recharge_enabled: 0,
    card_required: 0,
    card_present: 0,
    dispatch_hold: 0,
    quota_state: "available",
    evidence_source: "provider_dashboard",
    evidence_checked_at_ms: NOW - 1000,
    evidence_valid_until_ms: NOW + 60_000,
    request_limit: 100,
    token_limit: 100000,
    used_requests: 10,
    used_tokens: 20000,
    reserved_requests: 2,
    reserved_tokens: 5000,
  };
  const repo = new D1ProviderRepository(db);
  const snapshot = await repo.getSnapshot("groq-account", "day-2026-12-04", NOW);
  assert.equal(snapshot.quota.quotaUnit, "tokens");
  assert.equal(snapshot.quota.remainingRequests, 88);
  assert.equal(snapshot.quota.remainingTokens, 75000);
  assert.equal(snapshot.quota.remainingUnits, 75000);
  assert.equal(checkDispatchEligibility(snapshot, NOW).allowed, true);
});

test("snapshot lookup is pinned to the selected quota window", async () => {
  const db = new FakeD1();
  db.row = null;
  const repo = new D1ProviderRepository(db);
  assert.equal(await repo.getSnapshot("provider", "old-day", NOW), null);
  assert.deepEqual(db.last.values, ["provider", "old-day"]);
});

test("secret store reads only a named Worker secret binding and never stores its value in D1", async () => {
  const db = new FakeD1();
  db.row = { secret_binding_name: "GROQ_API_KEY" };
  const store = new D1SecretStore(db, { GROQ_API_KEY: "server-secret-value" });
  assert.equal(await store.getApiKey("groq-account"), "server-secret-value");
  assert.doesNotMatch(db.last.sql, /server-secret-value/);

  db.row = { secret_binding_name: "invalid binding name" };
  assert.equal(await store.getApiKey("provider"), null);
});

test("audit logger stores event metadata but never prompts or API-key fields", async () => {
  const db = new FakeD1();
  const logger = new D1AuditLogger(db, () => "event-identifier");
  await logger.record({
    event: "provider_call_completed",
    providerId: "provider",
    modelId: "model",
    familyId: "family",
    inputTokens: 12,
    outputTokens: 34,
    at: NOW,
    prompt: "must never be persisted",
    apiKey: "must never be persisted",
  });
  assert.match(db.last.sql, /INSERT INTO provider_audit_events/);
  assert.doesNotMatch(db.last.sql, /prompt|apiKey/i);
  assert.equal(db.last.values.includes("must never be persisted"), false);
  assert.equal(db.last.values.includes("provider"), true);
});

test("secret store returns null when Worker secret is absent", async () => {
  const db = new FakeD1();
  db.row = { secret_binding_name: "GROQ_API_KEY" };
  const store = new D1SecretStore(db, {});
  assert.equal(await store.getApiKey("groq-account"), null);
});

test("provider snapshot returns explicit micro-neuron units without treating them as tokens", async () => {
  const db = new FakeD1();
  db.row = {
    provider_id: "cloudflare-account", free_status: "VERIFIED_FREE", enabled: 1,
    billing_verified: 1, official_evidence_verified: 1,
    registry_evidence_valid_until_ms: NOW + 7 * 86_400_000,
    human_approved: 1, trial_approved: 0, trial_ends_at_ms: null,
    restrictions_acknowledged: 0, paid_path_enabled: 0,
    auto_recharge_enabled: 0, card_required: 0, card_present: 0, dispatch_hold: 0,
    quota_state: "available", evidence_source: "provider_dashboard",
    evidence_checked_at_ms: NOW - 1000, evidence_valid_until_ms: NOW + 60_000,
    request_limit: 100, token_limit: 0, used_requests: 2, used_tokens: 40,
    reserved_requests: 1, reserved_tokens: 100,
    quota_unit: "micro_neurons", unit_limit: 10_000_000_000,
    used_units: 2_000_000, reserved_units: 1_000_000,
  };
  const snapshot = await new D1ProviderRepository(db).getSnapshot(
    "cloudflare-account", "day-2026-12-05", NOW,
  );
  assert.equal(snapshot.quota.quotaUnit, "micro_neurons");
  assert.equal(snapshot.quota.remainingUnits, 9_997_000_000);
  assert.equal(snapshot.quota.remainingTokens, null);
  assert.equal(checkDispatchEligibility(snapshot, NOW).allowed, true);
});

test("candidate selection exposes server-controlled resource-unit model rates", async () => {
  const db = new FakeD1();
  db.rows = [{
    providerId: "cloudflare-account",
    adapterId: "cloudflare-workers-ai",
    modelId: "@cf/zai-org/glm-4.7-flash",
    familyId: "zai",
    windowId: "day-2026-12-05",
    quotaUnit: "micro_neurons",
    inputUnitsPerToken: 5500,
    outputUnitsPerToken: 36400,
  }];
  const candidates = await new D1ProviderRepository(db).selectCandidates({
    role: "analysis", dataClassification: "PUBLIC", now: NOW,
  });
  assert.equal(candidates[0].quotaUnit, "micro_neurons");
  assert.equal(candidates[0].inputUnitsPerToken, 5500);
  assert.equal(candidates[0].outputUnitsPerToken, 36400);
});


test("candidate selection exposes native Workers AI binding auth mode", async () => {
  const db = new FakeD1();
  db.rows = [{
    providerId: "cloudflare-workers-ai",
    adapterId: "cloudflare-workers-ai",
    authMode: "cloudflare_ai_binding",
    modelId: "@cf/zai-org/glm-4.7-flash",
    familyId: "zai",
    windowId: "day-2026-12-06",
    quotaUnit: "micro_neurons",
    inputUnitsPerToken: 5500,
    outputUnitsPerToken: 36400,
  }];
  const candidates = await new D1ProviderRepository(db).selectCandidates({
    role: "analysis", dataClassification: "PUBLIC", now: NOW,
  });
  assert.equal(candidates[0].authMode, "cloudflare_ai_binding");
  assert.equal(candidates[0].adapterId, "cloudflare-workers-ai");
  assert.match(db.last.sql, /m\.auth_mode AS authMode/);
});
