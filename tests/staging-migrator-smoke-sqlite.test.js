import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { buildSmokeSetupStatements } from "../worker/staging-migrator-smoke.js";

const MIGRATION_DIR = new URL("../migrations/", import.meta.url);
const NOW = 1_800_000_000_000;

function applyAllMigrations(db) {
  const files = readdirSync(MIGRATION_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  assert.ok(files.length >= 11, "expected migrations 0001 through 0011 or later");
  let expectedVersion = 1;
  for (const file of files) {
    // 0012 is explicitly reserved for the P3 engine/session identity migration.
    if (expectedVersion === 12) expectedVersion = 13;
    const prefix = String(expectedVersion).padStart(4, "0") + "_";
    assert.ok(
      file.startsWith(prefix),
      "migration sequence gap at " + file,
    );
    db.exec(readFileSync(new URL(file, MIGRATION_DIR), "utf8"));
    expectedVersion += 1;
  }
  return files;
}

function openMigratedDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const files = applyAllMigrations(db);
  return { db, files };
}

function recordingDb() {
  return {
    prepare(sql) {
      return {
        bind(...values) {
          return { sql, values };
        },
      };
    },
  };
}

function smokeSetup(suffix) {
  return buildSmokeSetupStatements(recordingDb(), {
    tokenProvider: "staging-token-probe-" + suffix,
    neuronProvider: "staging-neuron-probe-" + suffix,
    tokenWindows: ["token-a-" + suffix, "token-b-" + suffix],
    neuronWindows: ["neuron-a-" + suffix, "neuron-b-" + suffix],
    now: NOW,
  });
}

function execute(db, statement) {
  return db.prepare(statement.sql).run(...statement.values);
}

// The exact pre-fix statement from the defect: auth_mode is omitted, so the
// migration default ('api_key') is used with the Cloudflare adapter.
const LEGACY_MODEL_INSERT_SQL =
  "INSERT INTO provider_models (" +
  "provider_id,model_id,family_id,adapter_id,roles_csv,supports_public,enabled,priority," +
  "quota_unit,input_units_per_token,output_units_per_token" +
  ") VALUES (?,?,'zai','cloudflare-workers-ai'," +
  "'analysis,critique,alternative,answer',1,0,10,'micro_neurons',5500,36400)";

test("runs the exact smoke setup SQL against every real migration on SQLite", () => {
  const { db, files } = openMigratedDb();
  try {
    assert.ok(files.includes("0010_provider_auth_mode.sql"));
    assert.ok(files.includes("0011_groq_public_search_exception.sql"));

    const statements = smokeSetup("sqlite");
    assert.equal(statements.length, 7);

    const model = statements.find((statement) =>
      statement.sql.startsWith("INSERT INTO provider_models"));
    assert.ok(model, "smoke setup must include the provider model insert");

    for (const statement of statements) execute(db, statement);

    assert.match(model.sql, /auth_mode/);
    assert.match(model.sql, /cloudflare_ai_binding/);

    const modelRow = db.prepare(
      "SELECT adapter_id, auth_mode FROM provider_models WHERE provider_id=?",
    ).get("staging-neuron-probe-sqlite");
    assert.deepEqual({ ...modelRow }, {
      adapter_id: "cloudflare-workers-ai",
      auth_mode: "cloudflare_ai_binding",
    });

    const trigger = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' " +
      "AND name='provider_models_auth_mode_insert'",
    ).get();
    assert.equal(trigger?.name, "provider_models_auth_mode_insert");
  } finally {
    db.close();
  }
});

test("migration 0010 rejects the pre-fix insert that omits auth_mode", () => {
  const { db } = openMigratedDb();
  try {
    const [provider] = smokeSetup("legacy");
    execute(db, provider);

    assert.throws(
      () => execute(db, {
        sql: LEGACY_MODEL_INSERT_SQL,
        values: [provider.values[0], "@cf/zai-org/glm-4.7-flash"],
      }),
      (error) => {
        assert.match(
          String(error.message),
          /PROVIDER_AUTH_MODE_ADAPTER_MISMATCH/,
        );
        return true;
      },
    );

    const count = db.prepare(
      "SELECT COUNT(*) AS count FROM provider_models WHERE provider_id=?",
    ).get(provider.values[0]);
    assert.equal(count.count, 0);
  } finally {
    db.close();
  }
});
