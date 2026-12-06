import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { D1ProviderRepository, D1SecretStore } from "../src/d1-provider-repository.js";
import { D1QuotaLedger } from "../src/d1-quota-ledger.js";
import { createAdapterRegistry } from "../src/provider-adapters.js";
import { createCouncilGateway } from "../src/free-only-gateway.js";
import { createCouncilOrchestrator } from "../src/council-orchestrator.js";

const NOW = 1_800_000_000_000;
const PROVIDER_ID = "local-mock-test-only";
const MODEL_ID = "local/mock-council-v1";
const FAMILY_ID = "local-mock-family";
const WINDOW_ID = "local-test-window";
const API_KEY = "local-test-key-only";

class D1Statement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
    this.values = [];
  }

  bind(...values) {
    this.values = values;
    return this;
  }

  async all() {
    return {
      results: this.database.prepare(this.sql).all(...this.values).map((row) => ({ ...row })),
    };
  }

  async first() {
    const row = this.database.prepare(this.sql).get(...this.values);
    return row ? { ...row } : null;
  }

  async run() {
    const result = this.database.prepare(this.sql).run(...this.values);
    return {
      success: true,
      meta: { changes: Number(result.changes) },
    };
  }
}

class LocalSqliteD1 {
  constructor(database) {
    this.database = database;
  }

  prepare(sql) {
    return new D1Statement(this.database, sql);
  }
}

function createMigratedDatabase() {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  const migrationDirectory = new URL("../migrations/", import.meta.url);
  const migrations = readdirSync(migrationDirectory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  assert.ok(migrations.length >= 11, "P6 needs migrations 0001 through 0011");

  let expectedVersion = 1;
  migrations.forEach((name) => {
    // Migration 0012 is intentionally reserved for the P3 engine/session identity.
    if (expectedVersion === 12) expectedVersion = 13;
    const expectedPrefix = String(expectedVersion).padStart(4, "0") + "_";
    assert.ok(name.startsWith(expectedPrefix), "migration sequence gap at " + name);
    database.exec(readFileSync(new URL(name, migrationDirectory), "utf8"));
    expectedVersion += 1;
  });

  return database;
}

function seedLocalMockOnly(database, { approved = true } = {}) {
  database.prepare(
    "INSERT INTO provider_controls (" +
    "provider_id,free_status,enabled,billing_verified,official_evidence_verified," +
    "registry_evidence_valid_until_ms,human_approved,trial_approved,trial_ends_at_ms," +
    "restrictions_acknowledged,paid_path_enabled,auto_recharge_enabled,card_required," +
    "card_present,dispatch_hold,updated_at_ms,secret_binding_name,privacy_exception_acknowledged" +
    ") VALUES (?,'VERIFIED_FREE',1,1,1,?,?,0,NULL,0,0,0,0,0,0,?,?,0)",
  ).run(PROVIDER_ID, NOW + 86_400_000, approved ? 1 : 0, NOW, "MOCK_API_KEY");

  database.prepare(
    "INSERT INTO provider_models (" +
    "provider_id,model_id,family_id,adapter_id,auth_mode,roles_csv,supports_public," +
    "enabled,priority,quota_unit,input_units_per_token,output_units_per_token,privacy_mode" +
    ") VALUES (?,?,?,'local-mock','api_key'," +
    "'analysis,critique,alternative,answer',1,1,1,'tokens',1,1,'standard')",
  ).run(PROVIDER_ID, MODEL_ID, FAMILY_ID);

  database.prepare(
    "INSERT INTO provider_quota_windows (" +
    "provider_id,window_id,quota_state,evidence_source,evidence_checked_at_ms," +
    "evidence_valid_until_ms,request_limit,token_limit,window_starts_at_ms," +
    "window_ends_at_ms,quota_unit,unit_limit,used_units,reserved_units" +
    ") VALUES (?,?,'available','documented_limit_with_local_counter',?,?,20,1000000,?,?, 'tokens',1000000,0,0)",
  ).run(
    PROVIDER_ID,
    WINDOW_ID,
    NOW - 1000,
    NOW + 86_400_000,
    NOW - 1000,
    NOW + 86_400_000,
  );
}

function createDeterministicMockAdapter(calls) {
  return Object.freeze({
    async validatePreDispatch(input) {
      if (
        input.authMode !== "api_key" ||
        input.apiKey !== API_KEY ||
        input.modelId !== MODEL_ID ||
        input.dataClassification !== "PUBLIC" ||
        !["analysis", "critique", "alternative", "answer"].includes(input.role)
      ) {
        const error = new Error("LOCAL_MOCK_POLICY_MISMATCH");
        error.dispatchState = "not_sent";
        throw error;
      }
    },

    async complete(input) {
      calls.push({
        role: input.role,
        modelId: input.modelId,
        promptLength: input.prompt.length,
      });
      const labels = {
        analysis: "تحليل تجريبي محلي",
        critique: "نقد تجريبي محلي",
        alternative: "بدائل تجريبية محلية",
        answer: "خلاصة تجريبية محلية",
      };
      return {
        text: "[LOCAL MOCK ONLY] " + labels[input.role] + " — لم يُستدعَ أي نموذج حقيقي.",
        modelId: MODEL_ID,
        usage: { inputTokens: 18, outputTokens: 12 },
      };
    },
  });
}

function makeLocalRuntime({ approved = true } = {}) {
  const sqlite = createMigratedDatabase();
  seedLocalMockOnly(sqlite, { approved });
  const db = new LocalSqliteD1(sqlite);
  const repository = new D1ProviderRepository(db);
  const ledger = new D1QuotaLedger(db);
  const calls = [];
  let reservationNumber = 0;

  const gateway = createCouncilGateway({
    authenticate: async () => ({ subjectId: "local-test-owner" }),
    selectCandidates: (input) => repository.selectCandidates({ ...input, now: NOW }),
    getProviderSnapshot: (providerId, windowId) => repository.getSnapshot(providerId, windowId, NOW),
    secretStore: new D1SecretStore(db, { MOCK_API_KEY: API_KEY }),
    adapters: createAdapterRegistry([{
      adapterId: "local-mock",
      adapter: createDeterministicMockAdapter(calls),
    }]),
    quotaLedger: ledger,
    estimatePromptTokens: (prompt) =>
      Math.max(1, Math.ceil(new TextEncoder().encode(prompt).byteLength / 4)),
    newId: () => "local-reservation-" + (++reservationNumber),
    clock: () => NOW,
    providerRequestTimeoutMs: 2_000,
  });

  const orchestrator = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "local-test-owner" }),
    gateway,
    heartbeatIntervalMs: 60_000,
  });

  return { sqlite, db, repository, ledger, calls, gateway, orchestrator };
}

function parseSse(text) {
  return text.trim().split("\n\n").filter(Boolean).map((frame) => {
    const event = frame.match(/^event: ([^\r\n]+)$/m)?.[1];
    const data = frame.match(/^data: (.+)$/m)?.[1];
    return { event, data: data ? JSON.parse(data) : null };
  });
}

function councilRequest(prompt = "كيف يمكن تحسين تجربة مستخدم تطبيق بحث؟") {
  return new Request("https://local.test/v1/council/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt, dataClassification: "PUBLIC" }),
  });
}

test("P6 local mock traverses the real four-stage orchestrator, gateway, D1 ledger, and settlement triggers", async (t) => {
  const runtime = makeLocalRuntime();
  t.after(() => runtime.sqlite.close());

  const response = await runtime.orchestrator(councilRequest());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);

  const events = parseSse(await response.text());
  const started = events.filter((event) => event.event === "stage" && event.data.status === "started");
  const completed = events.filter((event) => event.event === "stage" && event.data.status === "completed");
  const done = events.find((event) => event.event === "done");

  assert.deepEqual(started.map((event) => event.data.id), ["analysis", "critique", "alternative", "answer"]);
  assert.deepEqual(completed.map((event) => event.data.id), ["analysis", "critique", "alternative", "answer"]);
  assert.equal(runtime.calls.length, 4);
  assert.equal(done.data.providerDiversity, "not_guaranteed");
  assert.match(done.data.answer, /^\[LOCAL MOCK ONLY\]/);
  assert.ok(completed.every((event) => event.data.engine.providerId === PROVIDER_ID));
  assert.ok(completed.every((event) => event.data.engine.modelId === MODEL_ID));
  assert.ok(completed.every((event) => event.data.usage.chargedUnits === 30));

  const reservationRows = runtime.sqlite.prepare(
    "SELECT status,dispatch_started_at_ms,actual_tokens,model_id,family_id " +
    "FROM quota_reservations ORDER BY created_at_ms,rowid",
  ).all();
  assert.equal(reservationRows.length, 4);
  assert.ok(reservationRows.every((row) => row.status === "settled"));
  assert.ok(reservationRows.every((row) => row.dispatch_started_at_ms === NOW));
  assert.ok(reservationRows.every((row) => row.actual_tokens === 30));
  assert.ok(reservationRows.every((row) => row.model_id === MODEL_ID));
  assert.ok(reservationRows.every((row) => row.family_id === FAMILY_ID));

  const quota = runtime.sqlite.prepare(
    "SELECT used_requests,reserved_requests,used_tokens,reserved_tokens,quota_state " +
    "FROM provider_quota_windows WHERE provider_id=? AND window_id=?",
  ).get(PROVIDER_ID, WINDOW_ID);
  assert.equal(quota.used_requests, 4);
  assert.equal(quota.reserved_requests, 0);
  assert.equal(quota.used_tokens, 120);
  assert.equal(quota.reserved_tokens, 0);
  assert.equal(quota.quota_state, "available");

  const audit = runtime.sqlite.prepare(
    "SELECT event_type,COUNT(*) AS count FROM provider_audit_events " +
    "WHERE provider_id=? GROUP BY event_type",
  ).all(PROVIDER_ID);
  assert.deepEqual(audit.map((row) => ({ event: row.event_type, count: row.count })), [
    { event: "provider_call_completed", count: 4 },
  ]);
});

test("P6 local mock still fails closed when human approval is removed", async (t) => {
  const runtime = makeLocalRuntime({ approved: false });
  t.after(() => runtime.sqlite.close());

  const response = await runtime.gateway(new Request("https://local.test/v1/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "اختبار",
      role: "analysis",
      dataClassification: "PUBLIC",
    }),
  }));

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "NO_ELIGIBLE_FREE_PROVIDER" });
  assert.equal(runtime.calls.length, 0);
  assert.equal(runtime.sqlite.prepare("SELECT COUNT(*) AS count FROM quota_reservations").get().count, 0);
});

test("the local mock is an offline test double, never a registered or live provider", async (t) => {
  const runtime = makeLocalRuntime();
  t.after(() => runtime.sqlite.close());

  assert.equal(runtime.sqlite.prepare(
    "SELECT COUNT(*) AS count FROM provider_controls WHERE provider_id='groq' AND enabled=1",
  ).get().count, 0);
  assert.equal(runtime.sqlite.prepare(
    "SELECT COUNT(*) AS count FROM provider_controls WHERE provider_id=? AND enabled=1",
  ).get(PROVIDER_ID).count, 1);
  const result = await runtime.gateway(new Request("https://local.test/v1/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "فحص محلي",
      role: "analysis",
      dataClassification: "PUBLIC",
    }),
  }));
  const payload = await result.json();
  assert.equal(payload.engine.providerId, PROVIDER_ID);
  assert.match(payload.answer, /^\[LOCAL MOCK ONLY\]/);
  assert.equal(runtime.calls.length, 1);
  assert.equal(runtime.sqlite.prepare(
    "SELECT COUNT(*) AS count FROM provider_controls WHERE provider_id='groq' AND dispatch_hold=0",
  ).get().count, 0);
});
