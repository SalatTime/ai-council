import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import {
  AUDIENCE,
  verifyGitHubActionsToken,
} from "../worker/staging-migrator-auth.js";
import {
  applyMigrations,
  discoverMigrationFiles,
  planMigrations,
  splitSqlStatements,
  validateMigrationSql,
  verifyFinalSchema,
} from "../worker/staging-migrator-migrations.js";
import {
  createD1QueryBudget,
  createStagingMigrator,
  STAGING_GUARD_VALUE,
} from "../worker/staging-migrator.js";
import { runInSixes } from "../worker/staging-migrator-smoke.js";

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
  kid: "ai-council-test-key",
  alg: "RS256",
  use: "sig",
  key_ops: ["verify"],
};

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function signToken(overrides = {}, headerOverrides = {}) {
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
    jti: "unit-test-jti-0123456789",
    run_id: "123456789",
    run_attempt: "1",
    iat: nowSeconds,
    exp: nowSeconds + 300,
    ...overrides,
  };
  const header = { alg: "RS256", kid: jwk.kid, typ: "JWT", ...headerOverrides };
  const encodedHeader = base64url(encoder.encode(JSON.stringify(header)));
  const encodedClaims = base64url(encoder.encode(JSON.stringify(claims)));
  const input = encodedHeader + "." + encodedClaims;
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

test("accepts a correctly signed GitHub Actions token for the exact staging workflow", async () => {
  const token = await signToken();
  const claims = await verifyGitHubActionsToken(token, {
    fetchImpl: jwksFetch(),
    now,
  });
  assert.equal(claims.repository_id, "1483886451");
  assert.equal(claims.environment, "staging-migrations");
  assert.equal(claims.ref, "refs/heads/main");
});

test("throttles repeated refreshes for unknown JWT key IDs", async () => {
  const token = await signToken({}, { kid: "unknown-staging-key" });
  let fetches = 0;
  const baseFetch = jwksFetch();
  const fetchImpl = async (...args) => {
    fetches += 1;
    return baseFetch(...args);
  };
  const first = await verifyGitHubActionsToken(token, { fetchImpl, now });
  const afterFirst = fetches;
  const second = await verifyGitHubActionsToken(token, { fetchImpl, now });
  assert.equal(first, null);
  assert.equal(second, null);
  assert.equal(afterFirst, 1);
  assert.equal(fetches, 1);
});

test("accepts different but valid workflow and dispatched commit SHAs", async () => {
  const token = await signToken({ workflow_sha: "b".repeat(40) });
  const claims = await verifyGitHubActionsToken(token, {
    fetchImpl: jwksFetch(),
    now,
  });
  assert.equal(claims.sha, "a".repeat(40));
  assert.equal(claims.workflow_sha, "b".repeat(40));
});

test("rejects a token for another repository before fetching signing keys", async () => {
  const token = await signToken({ repository_id: "999999999" });
  let fetched = false;
  const claims = await verifyGitHubActionsToken(token, {
    fetchImpl: async () => {
      fetched = true;
      throw new Error("must not fetch");
    },
    now,
  });
  assert.equal(claims, null);
  assert.equal(fetched, false);
});

test("rejects wrong environment, event, ref, audience, and stale tokens", async () => {
  for (const overrides of [
    { environment: "production" },
    { event_name: "pull_request" },
    { ref: "refs/heads/feature/untrusted" },
    { aud: "another-audience" },
    { aud: [] },
    { aud: null },
    { run_attempt: "2" },
    { exp: nowSeconds - 1 },
  ]) {
    const token = await signToken(overrides);
    const claims = await verifyGitHubActionsToken(token, {
      fetchImpl: jwksFetch(),
      now,
    });
    assert.equal(claims, null, JSON.stringify(overrides));
  }
});

test("rejects a repeated OIDC jti before acquiring the migration lock", async () => {
  const token = await signToken();
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  let lockAttempted = false;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        first: async () => ({ marker: STAGING_GUARD_VALUE }),
        all: async () => ({ success: true, results: [] }),
        run: async () => {
          if (/staging_migration_lock/.test(sql)) lockAttempted = true;
          return { success: true, meta: { changes: 0 } };
        },
      };
    },
    batch: async (statements) => statements.map(() => ({ success: true })),
  };
  const response = await worker.fetch(
    new Request("https://migrator.example/v1/migrations/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({ action: "apply" }),
    }),
    { STAGING_DB: db },
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "OIDC_TOKEN_ALREADY_USED");
  assert.equal(lockAttempted, false);
});

test("rejects a modified JWT signature", async () => {
  const token = await signToken();
  const parts = token.split(".");
  parts[2] = base64url(new Uint8Array(256).fill(7));
  const claims = await verifyGitHubActionsToken(parts.join("."), {
    fetchImpl: jwksFetch(),
    now,
  });
  assert.equal(claims, null);
});

test("limits remote D1 smoke reservation waves to six simultaneous operations", async () => {
  let active = 0;
  let maximum = 0;
  const values = Array.from({ length: 12 }, (_, index) => index);
  const results = await runInSixes(values, async (value) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active -= 1;
    return value * 2;
  });
  assert.equal(maximum, 6);
  assert.deepEqual(
    results.map((item) => item.status),
    values.map(() => "fulfilled"),
  );
  assert.deepEqual(
    results.map((item) => item.value),
    values.map((value) => value * 2),
  );
});

async function digestHex(value) {
  const digest = await webcrypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function migrationSource(sql, name = "0001_probe.sql") {
  const size = encoder.encode(sql).byteLength;
  return async (url) => {
    if (url === "https://api.github.com/repos/SalatTime/ai-council/git/trees/" +
      "a".repeat(40) + "?recursive=1") {
      return new Response(JSON.stringify({
        truncated: false,
        tree: [{ type: "blob", path: "migrations/" + name, size }],
      }), { status: 200 });
    }
    if (url === "https://raw.githubusercontent.com/SalatTime/ai-council/" +
      "a".repeat(40) + "/migrations/" + name) {
      return new Response(sql, { status: 200 });
    }
    throw new Error("Unexpected migration source URL: " + url);
  };
}

function migrationStateDb({ tables, ledger, hashes }) {
  const calls = { writes: 0, batches: [] };
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        sqlText: sql,
        bind(...args) { values = args; return this; },
        all: async () => {
          if (sql.includes("sqlite_master")) {
            return { success: true, results: tables.map((name) => ({ name })) };
          }
          if (sql === "SELECT name FROM d1_migrations") {
            return { success: true, results: ledger.map((name) => ({ name })) };
          }
          if (sql === "SELECT name,sha256 FROM staging_migration_hashes") {
            return { success: true, results: hashes.map((row) => ({ ...row })) };
          }
          throw new Error("Unexpected migration-state query: " + sql);
        },
        run: async () => {
          calls.writes += 1;
          return { success: true, meta: { changes: 1 }, values };
        },
      };
      return statement;
    },
    batch: async (statements) => {
      calls.writes += 1;
      calls.batches.push(statements);
      return statements.map(() => ({ success: true, meta: { changes: 1 } }));
    },
  };
  return { db, calls };
}

test("read-only migration plan validates SQL and reports pending files without writes", async () => {
  const sql = "CREATE TABLE probe (id INTEGER PRIMARY KEY);";
  const { db, calls } = migrationStateDb({
    tables: [],
    ledger: [],
    hashes: [],
  });
  const plan = await planMigrations(
    db,
    migrationSource(sql),
    "a".repeat(40),
  );
  assert.deepEqual(plan.alreadyApplied, []);
  assert.equal(plan.pending.length, 1);
  assert.equal(plan.pending[0].name, "0001_probe.sql");
  assert.equal(plan.pending[0].statementCount, 1);
  assert.equal(plan.pending[0].sha256, await digestHex(sql));
  assert.equal(plan.writeOperations, 0);
  assert.equal(calls.writes, 0);
});

test("read-only migration plan rejects changed content for an applied migration", async () => {
  const changedSql = "CREATE TABLE probe (id INTEGER, value TEXT);";
  const { db, calls } = migrationStateDb({
    tables: ["d1_migrations", "staging_migration_hashes"],
    ledger: ["0001_probe.sql"],
    hashes: [{ name: "0001_probe.sql", sha256: "0".repeat(64) }],
  });
  await assert.rejects(
    planMigrations(db, migrationSource(changedSql), "a".repeat(40)),
    /STAGING_MIGRATION_CONTENT_HASH_MISMATCH/,
  );
  assert.equal(calls.writes, 0);
});

test("applied migration and SHA-256 ledger row are written in the same D1 batch", async () => {
  const sql = "CREATE TABLE probe (id INTEGER PRIMARY KEY);";
  const { db, calls } = migrationStateDb({
    tables: ["d1_migrations", "staging_migration_hashes"],
    ledger: [],
    hashes: [],
  });
  const result = await applyMigrations(
    db,
    migrationSource(sql),
    "a".repeat(40),
  );
  assert.deepEqual(result.applied, ["0001_probe.sql"]);
  assert.equal(calls.batches.length, 1);
  const batchSql = calls.batches[0].map((statement) => statement.sqlText || "");
  assert.ok(batchSql.some((statement) => statement.includes("INSERT INTO d1_migrations")));
  assert.ok(batchSql.some((statement) => statement.includes("INSERT INTO staging_migration_hashes")));
});

test("splits trigger bodies, CASE expressions, comments, and quoted semicolons safely", () => {
  const sql = [
    "CREATE TRIGGER sample_trigger AFTER UPDATE ON sample",
    "BEGIN",
    "  UPDATE sample SET value = CASE WHEN value = 1 THEN 2 ELSE 3 END;",
    "  INSERT INTO sample_log(value) VALUES ('semi;colon');",
    "END;",
    "CREATE TABLE second_table (id INTEGER PRIMARY KEY);",
  ].join("\n");
  const statements = splitSqlStatements(sql);
  assert.equal(statements.length, 2);
  assert.match(statements[0], /CREATE TRIGGER/);
  assert.match(statements[1], /CREATE TABLE second_table/);
});

test("validates every committed project migration into D1 batch statements", async () => {
  const names = [
    "0001_quota_ledger.sql",
    "0002_worker_runtime.sql",
    "0003_current_quota_window.sql",
    "0004_hold_on_usage_overrun.sql",
    "0005_reservation_lifecycle.sql",
    "0006_free_only_billing_lock.sql",
    "0007_atomic_quota_audit.sql",
    "0008_dispatch_phase_reconciliation.sql",
    "0009_resource_quota_units.sql",
    "0010_provider_auth_mode.sql",
    "0011_groq_public_search_exception.sql",
  ];
  for (const name of names) {
    const sql = await readFile(new URL("../migrations/" + name, import.meta.url), "utf8");
    const statements = validateMigrationSql(sql);
    assert.ok(statements.length > 0, name);
    assert.ok(statements.length <= 100, name);
  }
});

test("final staging schema requires auth_mode and both adapter-mismatch triggers", async () => {
  const names = [
    "provider_controls", "provider_quota_windows", "quota_reservations",
    "provider_models", "provider_audit_events", "d1_migrations",
    "staging_migration_hashes", "provider_controls_free_only_insert",
    "provider_controls_free_only_update", "quota_reservations_no_parallel_pending",
    "quota_reservations_after_unknown_audit", "quota_reservations_validate_unit_settlement",
    "quota_reservations_after_unit_overrun", "provider_models_auth_mode_insert",
    "provider_models_auth_mode_update",
  ];
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (sql.includes("sqlite_master")) {
            return { success: true, results: names.map((name) => ({
              name,
              type: name.startsWith("provider_models_auth_mode") ||
                name.startsWith("provider_controls_") ||
                name.startsWith("quota_reservations_") ? "trigger" : "table",
            })) };
          }
          if (
            sql === "SELECT auth_mode FROM provider_models LIMIT 0" ||
            sql === "SELECT privacy_exception_acknowledged FROM provider_controls LIMIT 0" ||
            sql === "SELECT privacy_mode FROM provider_models LIMIT 0"
          ) {
            return { success: true, results: [] };
          }
          throw new Error("Unexpected schema verification query");
        },
      };
    },
  };
  const result = await verifyFinalSchema(db);
  assert.equal(result.providerAuthMode, "verified");
});

test("final staging schema fails closed when provider auth_mode is missing", async () => {
  const names = [
    "provider_controls", "provider_quota_windows", "quota_reservations",
    "provider_models", "provider_audit_events", "d1_migrations",
    "staging_migration_hashes", "provider_controls_free_only_insert",
    "provider_controls_free_only_update", "quota_reservations_no_parallel_pending",
    "quota_reservations_after_unknown_audit", "quota_reservations_validate_unit_settlement",
    "quota_reservations_after_unit_overrun", "provider_models_auth_mode_insert",
    "provider_models_auth_mode_update",
  ];
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (sql.includes("sqlite_master")) {
            return { success: true, results: names.map((name) => ({
              name,
              type: name.startsWith("provider_models_auth_mode") ||
                name.startsWith("provider_controls_") ||
                name.startsWith("quota_reservations_") ? "trigger" : "table",
            })) };
          }
          throw new Error("no such column: privacy_exception_acknowledged");
        },
      };
    },
  };
  await assert.rejects(verifyFinalSchema(db), /STAGING_PROVIDER_AUTH_MODE_SCHEMA_MISSING/);
});

test("final staging schema fails closed when privacy exception migration is missing", async () => {
  const names = [
    "provider_controls", "provider_quota_windows", "quota_reservations",
    "provider_models", "provider_audit_events", "d1_migrations",
    "staging_migration_hashes", "provider_controls_free_only_insert",
    "provider_controls_free_only_update", "quota_reservations_no_parallel_pending",
    "quota_reservations_after_unknown_audit", "quota_reservations_validate_unit_settlement",
    "quota_reservations_after_unit_overrun", "provider_models_auth_mode_insert",
    "provider_models_auth_mode_update",
  ];
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (sql.includes("sqlite_master")) {
            return { success: true, results: names.map((name) => ({
              name,
              type: name.startsWith("provider_models_auth_mode") ||
                name.startsWith("provider_controls_") ||
                name.startsWith("quota_reservations_") ? "trigger" : "table",
            })) };
          }
          if (sql === "SELECT auth_mode FROM provider_models LIMIT 0") {
            return { success: true, results: [] };
          }
          throw new Error("no such column: privacy_exception_acknowledged");
        },
      };
    },
  };
  await assert.rejects(
    verifyFinalSchema(db),
    /STAGING_PROVIDER_PRIVACY_EXCEPTION_SCHEMA_MISSING/,
  );
});

test("final staging schema fails closed when provider privacy mode is missing", async () => {
  const names = [
    "provider_controls", "provider_quota_windows", "quota_reservations",
    "provider_models", "provider_audit_events", "d1_migrations",
    "staging_migration_hashes", "provider_controls_free_only_insert",
    "provider_controls_free_only_update", "quota_reservations_no_parallel_pending",
    "quota_reservations_after_unknown_audit", "quota_reservations_validate_unit_settlement",
    "quota_reservations_after_unit_overrun", "provider_models_auth_mode_insert",
    "provider_models_auth_mode_update",
  ];
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (sql.includes("sqlite_master")) {
            return { success: true, results: names.map((name) => ({
              name,
              type: name.startsWith("provider_models_auth_mode") ||
                name.startsWith("provider_controls_") ||
                name.startsWith("quota_reservations_") ? "trigger" : "table",
            })) };
          }
          if (
            sql === "SELECT auth_mode FROM provider_models LIMIT 0" ||
            sql === "SELECT privacy_exception_acknowledged FROM provider_controls LIMIT 0"
          ) return { success: true, results: [] };
          throw new Error("no such column: privacy_mode");
        },
      };
    },
  };
  await assert.rejects(
    verifyFinalSchema(db),
    /STAGING_PROVIDER_PRIVACY_MODE_SCHEMA_MISSING/,
  );
});

test("Groq seed is quarantined and only records the authorized search exception", async () => {
  const migration = await readFile(
    new URL("../migrations/0011_groq_public_search_exception.sql", import.meta.url),
    "utf8",
  );
  assert.match(migration, /'BILLING_RISK'/);
  assert.match(migration, /'groq_free_quota_and_account_billing_unverified'/);
  assert.match(migration, /'GROQ_API_KEY'/);
  assert.match(migration, /'analysis,critique,alternative,answer,search'/);
  assert.match(migration, /'emergency_public_query_only'/);
  assert.match(migration, /privacy_exception_acknowledged/);
  assert.match(migration, /\n  0,\n  0,\n  0,\n  0,\n  1,/);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+provider_quota_windows/i);
  assert.doesNotMatch(migration, /UPDATE\s+provider_controls\s+SET\s+enabled\s*=\s*1/i);
});

test("refuses migrations that alter migrator control tables or use transaction control", () => {
  assert.throws(
    () => validateMigrationSql("DROP TABLE d1_migrations;"),
    /MIGRATION_CONTROL_TABLE_FORBIDDEN/,
  );
  assert.throws(
    () => validateMigrationSql("PRAGMA foreign_keys = OFF;"),
    /MIGRATION_STATEMENT_TYPE_FORBIDDEN/,
  );
});

test("discovers only contiguous numbered SQL files from the pinned commit tree", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    truncated: false,
    tree: [
      { type: "blob", path: "migrations/0002_second.sql", size: 20 },
      { type: "blob", path: "migrations/0001_first.sql", size: 20 },
      { type: "blob", path: "docs/readme.md", size: 10 },
    ],
  }), { status: 200, headers: { "content-type": "application/json" } });
  const files = await discoverMigrationFiles(fetchImpl, "a".repeat(40));
  assert.deepEqual(files.map((file) => file.name), [
    "0001_first.sql",
    "0002_second.sql",
  ]);
});

test("rejects a migration sequence gap", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    truncated: false,
    tree: [
      { type: "blob", path: "migrations/0001_first.sql", size: 20 },
      { type: "blob", path: "migrations/0003_third.sql", size: 20 },
    ],
  }), { status: 200 });
  await assert.rejects(
    discoverMigrationFiles(fetchImpl, "a".repeat(40)),
    /GITHUB_MIGRATION_SEQUENCE_GAP/,
  );
});

test("migrator health fails closed when no staging database binding exists", async () => {
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const response = await worker.fetch(new Request("https://migrator.example/health"), {});
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.mode, "staging-only");
  assert.equal(body.databaseBound, false);
  assert.equal(body.stagingGuardVerified, false);
  assert.equal(body.cloudflareApiTokenStored, false);
});

test("migrator health verifies the exact staging marker before reporting healthy", async () => {
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        first: async () => ({ marker: STAGING_GUARD_VALUE }),
        all: async () => ({ success: true, results: [] }),
      };
    },
    batch: async () => [],
  };
  const response = await worker.fetch(
    new Request("https://migrator.example/health"),
    { STAGING_DB: db },
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.databaseBound, true);
  assert.equal(body.stagingGuardVerified, true);
});

test("rejects malformed requests and bearer tokens before touching D1", async () => {
  let touched = false;
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const env = {
    STAGING_DB: {
      prepare() {
        touched = true;
        throw new Error("D1 must not be touched");
      },
      batch() {
        touched = true;
        throw new Error("D1 must not be touched");
      },
    },
  };

  const invalidBody = await worker.fetch(
    new Request("https://migrator.example/v1/migrations/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sql: "DROP TABLE anything" }),
    }),
    env,
  );
  assert.equal(invalidBody.status, 400);

  const invalidToken = await worker.fetch(
    new Request("https://migrator.example/v1/migrations/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer not-a-jwt",
      },
      body: JSON.stringify({ action: "apply" }),
    }),
    env,
  );
  assert.equal(invalidToken.status, 401);
  assert.equal(touched, false);
});

test("D1 query budget counts a batch once and fails closed at its limit", async () => {
  let calls = 0;
  let batchStatements = [];
  const rawDb = {
    prepare() {
      return {
        bind() { return this; },
        first: async () => ({ ok: true }),
        all: async () => ({ success: true, results: [] }),
        run: async () => ({ success: true }),
      };
    },
    batch: async (statements) => {
      calls += 1;
      batchStatements = statements;
      return statements.map(() => ({ success: true }));
    },
  };
  const db = createD1QueryBudget(rawDb, 2);
  await db.prepare("SELECT 1").first();
  const statement = db.prepare("UPDATE fixture SET value=1").bind();
  await db.batch([statement]);
  assert.equal(calls, 1);
  assert.equal(batchStatements.length, 1);
  assert.throws(
    () => db.prepare("SELECT 2").all(),
    /STAGING_D1_QUERY_BUDGET_EXCEEDED/,
  );
});

test("migration plan route validates OIDC but performs no D1 writes", async () => {
  const token = await signToken();
  const sql = "CREATE TABLE plan_probe (id INTEGER PRIMARY KEY);";
  const source = migrationSource(sql);
  const fetchImpl = async (url, options) => {
    if (url === "https://token.actions.githubusercontent.com/.well-known/jwks") {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=30",
        },
      });
    }
    return source(url, options);
  };
  let writes = 0;
  const worker = createStagingMigrator({ now: () => now, fetchImpl });
  const env = {
    STAGING_DB: {
      prepare(sqlText) {
        return {
          bind() { return this; },
          first: async () => ({ marker: STAGING_GUARD_VALUE }),
          all: async () => ({ success: true, results: [] }),
          run: async () => { writes += 1; return { success: true }; },
        };
      },
      batch: async () => {
        writes += 1;
        throw new Error("The plan endpoint must never batch writes");
      },
    },
  };
  const response = await worker.fetch(
    new Request("https://migrator.example/v1/migrations/plan", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({ action: "plan" }),
    }),
    env,
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.operation, "plan");
  assert.equal(body.writeOperations, 0);
  assert.deepEqual(body.pending.map((item) => item.name), ["0001_probe.sql"]);
  assert.equal(writes, 0);
});

test("requires the smoke action to use its dedicated endpoint", async () => {
  let touched = false;
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const response = await worker.fetch(
    new Request("https://migrator.example/v1/smoke", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "apply" }),
    }),
    {
      STAGING_DB: {
        prepare() { touched = true; throw new Error("must not touch D1"); },
        batch() { touched = true; throw new Error("must not touch D1"); },
      },
    },
  );
  assert.equal(response.status, 400);
  assert.equal(touched, false);
});

test("does not write unless the staging binding guard is present and exact", async () => {
  const token = await signToken();
  let writes = 0;
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const env = {
    STAGING_DB: {
      prepare(sql) {
        return {
          first: async () => {
            assert.match(sql, /__ai_council_staging_guard/);
            return null;
          },
        };
      },
      batch() {
        writes += 1;
        throw new Error("must not write");
      },
    },
  };
  const response = await worker.fetch(
    new Request("https://migrator.example/v1/migrations/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({ action: "apply" }),
    }),
    env,
  );
  assert.equal(response.status, 412);
  assert.equal(writes, 0);
});

test("rejects oversized streamed requests without Content-Length before touching D1", async () => {
  let touched = false;
  const worker = createStagingMigrator({ now: () => now, fetchImpl: jwksFetch() });
  const env = {
    STAGING_DB: {
      prepare() {
        touched = true;
        throw new Error("D1 must not be touched");
      },
      batch() {
        touched = true;
        throw new Error("D1 must not be touched");
      },
    },
  };
  const response = await worker.fetch(
    new Request("https://migrator.example/v1/migrations/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: " ".repeat(1024),
    }),
    env,
  );
  assert.equal(response.status, 400);
  assert.equal(touched, false);
});



test("pins the exact Worker origin and requires a separate protected job for every D1 phase", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/staging-migrate.yml", import.meta.url),
    "utf8",
  );
  const helper = await readFile(
    new URL("../.github/scripts/staging-migrator-call.sh", import.meta.url),
    "utf8",
  );
  const exactUrl = "https://ai-council-staging-migrator.scriblith.workers.dev";
  const expectedAck = "reviewers-main-only-3-phase-approval-v1";
  const environmentAckExpression = "$" + "{{ vars.STAGING_ENVIRONMENT_GATE_ACK }}";

  assert.ok(workflow.includes('STAGING_MIGRATOR_URL: "' + exactUrl + '"'));
  assert.doesNotMatch(workflow, /vars\.STAGING_MIGRATOR_URL/);

  const section = (name, nextName) => {
    const start = workflow.indexOf("  " + name + ":\n");
    assert.notEqual(start, -1, "missing workflow job: " + name);
    const end = nextName
      ? workflow.indexOf("  " + nextName + ":\n", start + 1)
      : workflow.length;
    assert.notEqual(end, -1, "missing next workflow job: " + nextName);
    return workflow.slice(start, end);
  };

  const plan = section("plan", "apply");
  const apply = section("apply", "smoke");
  const smoke = section("smoke");
  for (const [name, job, command] of [
    ["plan", plan, "staging-migrator-call.sh plan"],
    ["apply", apply, "staging-migrator-call.sh apply"],
    ["smoke", smoke, "staging-migrator-call.sh smoke"],
  ]) {
    assert.match(job, /environment:\n\s+name: staging-migrations/, name);
    assert.match(job, /id-token: write/, name);
    assert.ok(job.includes(command), name);
    assert.match(job, /refs\/heads\/main/, name);
    assert.ok(job.includes("STAGING_ENVIRONMENT_GATE_ACK: " + environmentAckExpression), name);
  }

  assert.match(plan, /needs: \[validate\]/);
  assert.match(apply, /needs: \[plan\]/);
  assert.match(smoke, /needs: \[apply\]/);
  assert.ok(helper.includes('readonly EXPECTED_MIGRATOR_URL="' + exactUrl + '"'));
  assert.ok(helper.includes('readonly EXPECTED_ENVIRONMENT_GATE_ACK="' + expectedAck + '"'));
  assert.match(helper, /workflow_dispatch/);
  assert.match(helper, /refs\/heads\/main/);
});
