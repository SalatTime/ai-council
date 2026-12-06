import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { D1ProviderRepository } from "../src/d1-provider-repository.js";

const CANDIDATE = "cloudflare-workers-ai";
const NOW = 1_800_000_000_000;

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  // Older Node runtimes do not expose node:sqlite. The Python migration suite
  // still runs the same SQL checks in CI.
}

class SqliteD1 {
  constructor(database) {
    this.database = database;
  }

  prepare(sql) {
    const database = this.database;
    return {
      values: [],
      bind(...values) {
        this.values = values;
        return this;
      },
      async all() {
        return { results: database.prepare(sql).all(...this.values) };
      },
    };
  }
}

async function loadDatabase() {
  const directory = new URL("../migrations/", import.meta.url);
  const files = (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const database = new DatabaseSync(":memory:");
  for (const file of files) {
    database.exec(await readFile(new URL(file, directory), "utf8"));
  }
  return database;
}

test("Cloudflare candidate row is quarantined with no quota window", {
  skip: DatabaseSync === null,
}, async () => {
  const database = await loadDatabase();
  try {
    const control = database.prepare(
      `SELECT free_status, enabled, billing_verified,
              official_evidence_verified, registry_evidence_valid_until_ms,
              human_approved, paid_path_enabled, auto_recharge_enabled,
              card_required, card_present, dispatch_hold, hold_reason,
              secret_binding_name
       FROM provider_controls WHERE provider_id = ?`,
    ).get(CANDIDATE);
    assert.deepEqual({ ...control }, {
      free_status: "BILLING_RISK",
      enabled: 0,
      billing_verified: 0,
      official_evidence_verified: 0,
      registry_evidence_valid_until_ms: null,
      human_approved: 0,
      paid_path_enabled: 0,
      auto_recharge_enabled: 0,
      card_required: 0,
      card_present: 0,
      dispatch_hold: 1,
      hold_reason: "owner_billing_account_verification_and_free_quota_setup_required",
      secret_binding_name: null,
    });

    const model = database.prepare(
      `SELECT model_id, family_id, adapter_id, roles_csv, supports_public,
              enabled, quota_unit, input_units_per_token,
              output_units_per_token, auth_mode, privacy_mode
       FROM provider_models WHERE provider_id = ?`,
    ).get(CANDIDATE);
    assert.deepEqual({ ...model }, {
      model_id: "@cf/zai-org/glm-4.7-flash",
      family_id: "zai",
      adapter_id: "cloudflare-workers-ai",
      roles_csv: "analysis,critique,alternative,answer",
      supports_public: 1,
      enabled: 0,
      quota_unit: "micro_neurons",
      input_units_per_token: 5500,
      output_units_per_token: 36400,
      auth_mode: "cloudflare_ai_binding",
      privacy_mode: "standard",
    });

    const windows = database.prepare(
      "SELECT COUNT(*) AS count FROM provider_quota_windows WHERE provider_id = ?",
    ).get(CANDIDATE);
    assert.equal(windows.count, 0);
  } finally {
    database.close();
  }
});

test("selectCandidates returns zero for the quarantined candidate", {
  skip: DatabaseSync === null,
}, async () => {
  const database = await loadDatabase();
  try {
    const repository = new D1ProviderRepository(new SqliteD1(database));
    const candidates = await repository.selectCandidates({
      role: "analysis",
      dataClassification: "PUBLIC",
      now: NOW,
    });
    assert.deepEqual(candidates, []);
  } finally {
    database.close();
  }
});

test("selectCandidates stays at zero even with a quota-window fixture", {
  skip: DatabaseSync === null,
}, async () => {
  const database = await loadDatabase();
  try {
    database.exec(`
      INSERT INTO provider_quota_windows (
        provider_id, window_id, quota_state, evidence_source,
        evidence_checked_at_ms, evidence_valid_until_ms,
        request_limit, token_limit, window_starts_at_ms, window_ends_at_ms,
        quota_unit, unit_limit
      ) VALUES (
        '${CANDIDATE}', 'fixture-day', 'available', 'provider_dashboard',
        ${NOW - 1000}, ${NOW + 60_000}, 10, 0,
        ${NOW - 86_400_000}, ${NOW + 60_000},
        'micro_neurons', 10000000000
      );
      UPDATE provider_models SET enabled = 1 WHERE provider_id = '${CANDIDATE}';
    `);

    const repository = new D1ProviderRepository(new SqliteD1(database));
    const candidates = await repository.selectCandidates({
      role: "analysis",
      dataClassification: "PUBLIC",
      now: NOW,
    });
    assert.deepEqual(candidates, []);
  } finally {
    database.close();
  }
});
