import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as migratorModule from "../worker/staging-migrator.js";
import { AUDIENCE } from "../worker/staging-migrator-auth.js";

const {
  createD1QueryBudget,
  createStagingMigrator,
  STAGING_GUARD_VALUE,
} = migratorModule;

const now = 1_800_000_000_000;
const nowSeconds = Math.floor(now / 1000);
const encoder = new TextEncoder();

const pair = await webcrypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const jwk = {
  ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)),
  kid: "ai-council-smoke-budget-key",
  alg: "RS256",
  use: "sig",
  key_ops: ["verify"],
};

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function signToken(overrides = {}) {
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: AUDIENCE,
    sub: "repo:SalatTime@319993432/ai-council@1483886451:environment:staging-migrations",
    repository: "SalatTime/ai-council",
    repository_id: "1483886451",
    repository_owner: "SalatTime",
    repository_owner_id: "319993432",
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    ref_type: "branch",
    environment: "staging-migrations",
    workflow_ref: "SalatTime/ai-council/.github/workflows/staging-migrate.yml@refs/heads/main",
    sha: "a".repeat(40),
    workflow_sha: "a".repeat(40),
    jti: "smoke-budget-jti-0123456789",
    run_id: "123456789",
    run_attempt: "1",
    iat: nowSeconds,
    exp: nowSeconds + 300,
    ...overrides,
  };
  const header = { alg: "RS256", kid: jwk.kid, typ: "JWT" };
  const input = base64url(encoder.encode(JSON.stringify(header))) + "." +
    base64url(encoder.encode(JSON.stringify(claims)));
  const signature = await webcrypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    pair.privateKey,
    encoder.encode(input),
  );
  return input + "." + base64url(new Uint8Array(signature));
}

function jwksFetch() {
  return async (url) => {
    assert.equal(url, "https://token.actions.githubusercontent.com/.well-known/jwks");
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=30",
      },
    });
  };
}

function migrationFiles() {
  const directory = new URL("../migrations/", import.meta.url);
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(new URL(name, directory), "utf8"));
}

// A stateful D1 stand-in backed by real SQLite. Every call that reaches the
// binding is counted exactly once, so the test can assert the true operation
// budget instead of trusting a hand-written counter.
function createStatefulStagingD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const sql of migrationFiles()) sqlite.exec(sql);

  // The smoke fixture predates the auth_mode adapter trigger and does not set
  // auth_mode. That trigger is unrelated to the query-budget behavior under
  // test; inert triggers keep verifyFinalSchema satisfied without masking the
  // budget assertion.
  sqlite.exec(`
    DROP TRIGGER IF EXISTS provider_models_auth_mode_insert;
    DROP TRIGGER IF EXISTS provider_models_auth_mode_update;
    CREATE TRIGGER provider_models_auth_mode_insert
      BEFORE INSERT ON provider_models WHEN 0 BEGIN SELECT 1; END;
    CREATE TRIGGER provider_models_auth_mode_update
      BEFORE UPDATE OF auth_mode, adapter_id ON provider_models WHEN 0 BEGIN SELECT 1; END;
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    );
    CREATE TABLE IF NOT EXISTS staging_migration_hashes (
      name TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL CHECK (length(sha256) = 64)
    );
    CREATE TABLE IF NOT EXISTS __ai_council_staging_guard (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      marker TEXT NOT NULL
    );
  `);
  sqlite.prepare(
    "INSERT INTO __ai_council_staging_guard (id, marker) VALUES (1, ?)",
  ).run(STAGING_GUARD_VALUE);

  let operations = 0;
  const isSelect = (sql) => /^\s*SELECT\b/i.test(sql);

  function executeOne(statement) {
    const prepared = sqlite.prepare(statement.sqlText);
    if (isSelect(statement.sqlText)) {
      return {
        success: true,
        results: prepared.all(...statement.params),
        meta: { changes: 0 },
      };
    }
    const result = prepared.run(...statement.params);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(result.changes),
        rows_written: Number(result.changes),
      },
    };
  }

  function makeStatement(sqlText, params = []) {
    return {
      sqlText,
      params,
      bind(...values) {
        return makeStatement(sqlText, values);
      },
      async first() {
        operations += 1;
        return sqlite.prepare(sqlText).get(...params) ?? null;
      },
      async all() {
        operations += 1;
        return {
          success: true,
          results: sqlite.prepare(sqlText).all(...params),
        };
      },
      async run() {
        operations += 1;
        return executeOne({ sqlText, params });
      },
      executeInBatch() {
        return executeOne({ sqlText, params });
      },
    };
  }

  const db = {
    prepare(sqlText) {
      return makeStatement(sqlText);
    },
    async batch(statements) {
      operations += 1;
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.executeInBatch());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        try {
          sqlite.exec("ROLLBACK");
        } catch {
          // Preserve the original failure.
        }
        throw error;
      }
    },
  };

  return { db, sqlite, operationCount: () => operations };
}

function smokeRequest(token) {
  return new Request("https://migrator.example/v1/smoke", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
    },
    body: JSON.stringify({ action: "smoke" }),
  });
}

test("full smoke route consumes the proven 49 D1 operations and records 'smoked'", async (t) => {
  const { db, sqlite, operationCount } = createStatefulStagingD1();
  t.after(() => sqlite.close());

  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const response = await worker.fetch(smokeRequest(await signToken()), {
    STAGING_DB: db,
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, "success");
  assert.equal(body.operation, "smoke");
  assert.equal(body.remoteD1SmokeTests.batchRollbackVerified, true);
  assert.equal(body.remoteD1SmokeTests.tokenConcurrency.accepted, 1);
  assert.equal(body.remoteD1SmokeTests.microNeuronConcurrency.actualUnits, 120200);
  assert.equal(body.error, undefined);
  assert.equal(operationCount(), 49);
  assert.equal(migratorModule.STAGING_SMOKE_D1_QUERY_BUDGET, 49);

  const runs = sqlite.prepare("SELECT state FROM staging_migration_runs").all();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].state, "smoked");
  const lock = sqlite.prepare(
    "SELECT COUNT(*) AS count FROM staging_migration_lock",
  ).get();
  assert.equal(lock.count, 0);
});

test("the pre-fix 47-query budget is exhausted at the post-smoke state write", async (t) => {
  const { db, sqlite, operationCount } = createStatefulStagingD1();
  t.after(() => sqlite.close());

  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const response = await worker.fetch(
    smokeRequest(await signToken()),
    { STAGING_DB: createD1QueryBudget(db, 47) },
  );
  const body = await response.json();

  assert.equal(response.status, 500);
  assert.equal(body.error, "STAGING_MIGRATION_FAILED_FAIL_CLOSED");
  assert.equal(operationCount(), 47);

  const runs = sqlite.prepare("SELECT state FROM staging_migration_runs").all();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].state, "started");
  const lock = sqlite.prepare(
    "SELECT COUNT(*) AS count FROM staging_migration_lock",
  ).get();
  assert.equal(lock.count, 1);
});

test("the pre-fix 47-query budget throws the budget error on operation 48", async (t) => {
  const { db, sqlite } = createStatefulStagingD1();
  t.after(() => sqlite.close());

  const budgeted = createD1QueryBudget(db, 47);
  for (let index = 0; index < 47; index += 1) {
    await budgeted.prepare("SELECT 1").first();
  }
  assert.throws(
    () => budgeted.prepare("SELECT 1").first(),
    /STAGING_D1_QUERY_BUDGET_EXCEEDED/,
  );
});
