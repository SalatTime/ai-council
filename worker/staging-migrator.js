import { verifyGitHubActionsToken } from "./staging-migrator-auth.js";
import { applyMigrations, planMigrations, verifyFinalSchema } from "./staging-migrator-migrations.js";
import { runStagingD1SmokeTests } from "./staging-migrator-smoke.js";

export const STAGING_GUARD_VALUE =
  "ai-council-staging-only-v1-7e9bc3f0-7e8d-4a8f-b5d2-55a4a4b9e31c";

const STAGING_GUARD_TABLE = "__ai_council_staging_guard";
// SQLite and D1 reserve these prefixes for internal storage (_cf_KV is the
// D1 metadata table and cannot be dropped or queried by user code).
const INTERNAL_SCHEMA_NAME = /^(?:sqlite_|_cf_)/i;
const CONTROL_TABLE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const LOCK_LEASE_MS = 20 * 60 * 1000;

class StagingBootstrapError extends Error {
  constructor(code) {
    super(code);
    this.name = "StagingBootstrapError";
    this.code = code;
  }
}

function response(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function first(db, sql, ...values) {
  const statement = db.prepare(sql);
  return (values.length ? statement.bind(...values) : statement).first();
}

async function all(db, sql, ...values) {
  const statement = db.prepare(sql);
  const result = await (values.length ? statement.bind(...values) : statement).all();
  if (!result || result.success === false || !Array.isArray(result.results)) {
    throw new Error("STAGING_D1_READ_FAILED");
  }
  return result.results;
}

async function run(db, sql, ...values) {
  const statement = db.prepare(sql);
  const result = await (values.length ? statement.bind(...values) : statement).run();
  if (!result || result.success === false) throw new Error("STAGING_D1_WRITE_FAILED");
  return result;
}

function resultChanges(result) {
  return Number(result?.meta?.changes ?? result?.meta?.rows_written ?? 0);
}

const RAW_D1_STATEMENT = Symbol("raw-d1-statement");

export function createD1QueryBudget(database, maxQueries) {
  if (
    !database ||
    typeof database.prepare !== "function" ||
    typeof database.batch !== "function" ||
    !Number.isSafeInteger(maxQueries) ||
    maxQueries < 1
  ) {
    throw new TypeError("A valid D1 binding and positive query budget are required.");
  }

  let queryCount = 0;
  const charge = () => {
    queryCount += 1;
    if (queryCount > maxQueries) {
      throw new Error("STAGING_D1_QUERY_BUDGET_EXCEEDED");
    }
  };

  const wrapStatement = (statement) => {
    const wrapped = {
      bind(...values) {
        return wrapStatement(statement.bind(...values));
      },
      run(...args) {
        charge();
        return statement.run(...args);
      },
      all(...args) {
        charge();
        return statement.all(...args);
      },
      first(...args) {
        charge();
        return statement.first(...args);
      },
    };
    wrapped[RAW_D1_STATEMENT] = statement;
    return wrapped;
  };

  return {
    prepare(sql) {
      return wrapStatement(database.prepare(sql));
    },
    batch(statements) {
      charge();
      const rawStatements = statements.map(
        (statement) => statement?.[RAW_D1_STATEMENT] ?? statement,
      );
      return database.batch(rawStatements);
    },
  };
}

async function verifyStagingBinding(db) {
  let guard;
  try {
    guard = await first(
      db,
      "SELECT marker FROM " + STAGING_GUARD_TABLE + " WHERE id = 1",
    );
  } catch {
    return false;
  }
  if (!guard || guard.marker !== STAGING_GUARD_VALUE) return false;

  let rows;
  try {
    rows = await all(db, "SELECT name FROM sqlite_master WHERE type = 'table'");
  } catch {
    return false;
  }
  const names = new Set(rows.map((row) => row.name));
  const existingProjectTables = [
    "provider_controls",
    "provider_quota_windows",
    "quota_reservations",
    "provider_models",
    "provider_audit_events",
  ];
  // The production database was bootstrapped manually rather than through
  // Wrangler. Refuse a database with project tables but no Wrangler ledger.
  if (!names.has("d1_migrations") &&
      existingProjectTables.some((name) => names.has(name))) {
    return false;
  }
  return true;
}

async function readUserSchemaObjects(db) {
  const rows = await all(
    db,
    "SELECT type, name FROM sqlite_master " +
    "WHERE type IN ('table','view','trigger','index')",
  );
  return rows.filter((row) => {
    if (!row || typeof row.type !== "string" || typeof row.name !== "string") {
      throw new StagingBootstrapError("STAGING_SCHEMA_STATE_AMBIGUOUS");
    }
    return !INTERNAL_SCHEMA_NAME.test(row.name);
  });
}

async function readGuardMarker(db) {
  const guard = await first(
    db,
    "SELECT marker FROM " + STAGING_GUARD_TABLE + " WHERE id = 1",
  );
  return guard && typeof guard.marker === "string" ? guard.marker : null;
}

async function bootstrapStagingGuard(db) {
  const objects = await readUserSchemaObjects(db);
  const guardTable = objects.find(
    (object) => object.type === "table" && object.name === STAGING_GUARD_TABLE,
  );

  if (guardTable) {
    const marker = await readGuardMarker(db);
    if (marker === STAGING_GUARD_VALUE && objects.length === 1) {
      return { created: false, alreadyBootstrapped: true };
    }
    if (marker === STAGING_GUARD_VALUE) {
      throw new StagingBootstrapError("STAGING_BOOTSTRAP_NOT_PRISTINE");
    }
    // Never repair a wrong marker, even by overwriting it with the exact value.
    throw new StagingBootstrapError("STAGING_BOOTSTRAP_GUARD_MISMATCH");
  }

  if (objects.length !== 0) {
    throw new StagingBootstrapError("STAGING_BOOTSTRAP_NOT_PRISTINE");
  }

  // One D1 batch is one transaction: the guard table and its exact marker
  // become visible together, or neither is persisted.
  const statements = [
    db.prepare(
      "CREATE TABLE IF NOT EXISTS " + STAGING_GUARD_TABLE + " (" +
      "id INTEGER PRIMARY KEY CHECK (id = 1), " +
      "marker TEXT NOT NULL" +
      ")",
    ),
    db.prepare(
      "INSERT INTO " + STAGING_GUARD_TABLE + " (id, marker) VALUES (1, ?) " +
      "ON CONFLICT(id) DO NOTHING",
    ).bind(STAGING_GUARD_VALUE),
  ];
  const results = await db.batch(statements);
  if (
    !Array.isArray(results) ||
    results.length !== statements.length ||
    results.some((item) => item?.success === false)
  ) {
    throw new StagingBootstrapError("STAGING_BOOTSTRAP_BATCH_FAILED");
  }

  // A simultaneous first-run bootstrap may commit between the pristine read
  // and this batch. Claim success only when the persisted final state proves
  // the exact marker and no extra user objects.
  const finalObjects = await readUserSchemaObjects(db);
  const finalGuardTables = finalObjects.filter(
    (object) => object.type === "table" && object.name === STAGING_GUARD_TABLE,
  );
  if (finalObjects.length !== 1 || finalGuardTables.length !== 1 ||
      (await readGuardMarker(db)) !== STAGING_GUARD_VALUE) {
    throw new StagingBootstrapError("STAGING_BOOTSTRAP_VERIFICATION_FAILED");
  }
  return { created: true, alreadyBootstrapped: false };
}

async function ensureControlTables(db) {
  const statements = [
    db.prepare(
      "CREATE TABLE IF NOT EXISTS d1_migrations (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, " +
      "name TEXT UNIQUE, " +
      "applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL" +
      ")",
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS staging_migration_runs (" +
      "jti TEXT PRIMARY KEY, " +
      "run_id TEXT NOT NULL, " +
      "run_attempt INTEGER NOT NULL, " +
      "commit_sha TEXT NOT NULL, " +
      "state TEXT NOT NULL CHECK (state IN ('started','applied','smoked','failed','blocked')), " +
      "started_at_ms INTEGER NOT NULL, " +
      "finished_at_ms INTEGER, " +
      "migration_count INTEGER NOT NULL DEFAULT 0" +
      ")",
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS staging_migration_lock (" +
      "id INTEGER PRIMARY KEY CHECK (id = 1), " +
      "run_id TEXT NOT NULL, " +
      "lease_until_ms INTEGER NOT NULL" +
      ")",
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS staging_migration_hashes (" +
      "name TEXT PRIMARY KEY, " +
      "sha256 TEXT NOT NULL CHECK (length(sha256) = 64)" +
      ")",
    ),
  ];
  const results = await db.batch(statements);
  if (
    !Array.isArray(results) ||
    results.length !== statements.length ||
    results.some((item) => item?.success === false)
  ) {
    throw new Error("STAGING_CONTROL_TABLE_SETUP_FAILED");
  }
}

async function pruneControlTables(db, now) {
  await run(
    db,
    "DELETE FROM staging_migration_runs " +
    "WHERE state IN ('applied','smoked','failed','blocked') AND started_at_ms < ?",
    now - CONTROL_TABLE_RETENTION_MS,
  );
}

async function acquireLock(db, lockOwner, now) {
  const result = await run(
    db,
    "INSERT INTO staging_migration_lock (id,run_id,lease_until_ms) " +
    "VALUES (1,?,?) " +
    "ON CONFLICT(id) DO UPDATE SET " +
    "run_id=excluded.run_id,lease_until_ms=excluded.lease_until_ms " +
    "WHERE staging_migration_lock.lease_until_ms < ?",
    lockOwner,
    now + LOCK_LEASE_MS,
    now,
  );
  return resultChanges(result) === 1;
}

async function releaseLock(db, lockOwner) {
  await run(
    db,
    "DELETE FROM staging_migration_lock WHERE id=1 AND run_id=?",
    lockOwner,
  );
}

async function setRunState(db, jti, state, count, now) {
  await run(
    db,
    "UPDATE staging_migration_runs " +
    "SET state=?,migration_count=?,finished_at_ms=? " +
    "WHERE jti=? AND state='started'",
    state,
    count,
    now,
    jti,
  );
}

async function readRequestAction(request) {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > 256) return null;
  }

  let raw = "";
  const reader = request.body?.getReader?.();
  if (reader) {
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        if (!(item.value instanceof Uint8Array)) return null;
        size += item.value.byteLength;
        if (size > 256) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(item.value);
      }
    } catch {
      return null;
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  } else {
    try {
      raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 256) return null;
    } catch {
      return null;
    }
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !["bootstrap", "plan", "apply", "smoke"].includes(body.action)
  ) return null;
  return body.action;
}

export function createStagingMigrator({
  fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) {
  if (typeof fetchImpl !== "function" || typeof now !== "function") {
    throw new TypeError("Invalid staging migrator dependencies.");
  }

  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/health" && request.method === "GET") {
        const databaseBound = Boolean(env?.STAGING_DB &&
          typeof env.STAGING_DB.prepare === "function" &&
          typeof env.STAGING_DB.batch === "function");
        const stagingGuardVerified = databaseBound
          ? await verifyStagingBinding(env.STAGING_DB)
          : false;
        const stagingDatabasePristine = databaseBound
          ? await readUserSchemaObjects(env.STAGING_DB)
            .then((objects) => objects.length === 0)
            .catch(() => false)
          : false;
        return response(databaseBound && stagingGuardVerified ? 200 : 503, {
          service: "ai-council-staging-migrator",
          mode: "staging-only",
          databaseBound,
          stagingGuardVerified,
          stagingDatabasePristine,
          cloudflareApiTokenStored: false,
        });
      }
      const routeAction = url.pathname === "/v1/bootstrap"
        ? "bootstrap"
        : url.pathname === "/v1/migrations/plan"
          ? "plan"
          : url.pathname === "/v1/migrations/apply"
            ? "apply"
            : url.pathname === "/v1/smoke"
              ? "smoke"
              : null;
      if (!routeAction) return response(404, { error: "NOT_FOUND" });
      if (request.method !== "POST") {
        return response(405, { error: "METHOD_NOT_ALLOWED" });
      }
      if ((await readRequestAction(request)) !== routeAction) {
        return response(400, { error: "INVALID_REQUEST" });
      }

      const authorization = request.headers.get("authorization") || "";
      const bearer = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(authorization);
      if (!bearer) return response(401, { error: "UNAUTHORIZED" });

      let claims;
      try {
        claims = await verifyGitHubActionsToken(bearer[1], {
          fetchImpl,
          now: now(),
        });
      } catch {
        return response(503, { error: "OIDC_VERIFICATION_UNAVAILABLE" });
      }
      if (!claims) return response(401, { error: "UNAUTHORIZED" });

      const rawDb = env?.STAGING_DB;
      if (!rawDb || typeof rawDb.prepare !== "function" ||
          typeof rawDb.batch !== "function") {
        return response(503, { error: "STAGING_D1_BINDING_REQUIRED" });
      }

      if (routeAction === "bootstrap") {
        try {
          const bootstrap = await bootstrapStagingGuard(rawDb);
          return response(200, {
            status: "success",
            operation: "bootstrap",
            database: "ai-council-staging",
            sourceCommit: claims.sha,
            stagingGuardVerified: true,
            created: bootstrap.created,
            alreadyBootstrapped: bootstrap.alreadyBootstrapped,
            cloudflareApiTokenStored: false,
          });
        } catch (error) {
          if (error instanceof StagingBootstrapError &&
              (error.code === "STAGING_BOOTSTRAP_GUARD_MISMATCH" ||
               error.code === "STAGING_BOOTSTRAP_NOT_PRISTINE")) {
            return response(409, { error: error.code });
          }
          return response(500, { error: "STAGING_BOOTSTRAP_FAILED_FAIL_CLOSED" });
        }
      }

      // D1 Free allows 50 D1 queries per Worker invocation, and one
      // db.batch() call counts as a single query regardless of how many
      // statements it contains. The separate Workers HTTP subrequest limit is
      // not part of this budget. Keep the smoke route at 47 D1 queries.
      const db = routeAction === "smoke"
        ? createD1QueryBudget(rawDb, 47)
        : rawDb;
      if (!(await verifyStagingBinding(db))) {
        return response(412, { error: "STAGING_BINDING_GUARD_FAILED" });
      }

      // Read-only preflight: validate OIDC, staging binding, migration source,
      // SQL parsing and existing migration hashes before the first write.
      if (routeAction === "plan") {
        try {
          const plan = await planMigrations(db, fetchImpl, claims.sha);
          return response(200, {
            status: "planned",
            operation: "plan",
            database: "ai-council-staging",
            ...plan,
          });
        } catch {
          return response(500, { error: "STAGING_MIGRATION_PLAN_FAILED_FAIL_CLOSED" });
        }
      }

      const startedAt = now();
      const runId = String(claims.run_id);
      const runAttempt = Number(claims.run_attempt);
      const lockOwner = runId + ":" + String(runAttempt) + ":" + claims.jti;
      let runCreated = false;
      let lockAcquired = false;
      let migrationCount = 0;

      try {
        await ensureControlTables(db);
        const jtiInsert = await run(
          db,
          "INSERT INTO staging_migration_runs (" +
          "jti,run_id,run_attempt,commit_sha,state,started_at_ms,migration_count" +
          ") VALUES (?,?,?,?,'started',?,0) ON CONFLICT(jti) DO NOTHING",
          claims.jti,
          runId,
          runAttempt,
          claims.sha,
          startedAt,
        );
        if (resultChanges(jtiInsert) !== 1) {
          return response(409, { error: "OIDC_TOKEN_ALREADY_USED" });
        }
        runCreated = true;

        lockAcquired = await acquireLock(db, lockOwner, startedAt);
        if (!lockAcquired) {
          await setRunState(db, claims.jti, "blocked", 0, now());
          return response(409, { error: "STAGING_MIGRATION_ALREADY_RUNNING" });
        }
        await pruneControlTables(db, startedAt);

        let migrations = {
          applied: [],
          skipped: [],
          totalMigrationFiles: 0,
        };
        if (routeAction === "apply") {
          migrations = await applyMigrations(db, fetchImpl, claims.sha);
          migrationCount = migrations.applied.length + migrations.skipped.length;
        }

        const schema = await verifyFinalSchema(db);
        const smokeTests = routeAction === "smoke"
          ? await runStagingD1SmokeTests(db, now())
          : undefined;

        await setRunState(
          db,
          claims.jti,
          routeAction === "apply" ? "applied" : "smoked",
          migrationCount,
          now(),
        );
        return response(200, {
          status: "success",
          operation: routeAction,
          database: "ai-council-staging",
          sourceCommit: claims.sha,
          schema,
          ...(routeAction === "apply"
            ? {
                migrationsApplied: migrations.applied,
                migrationsAlreadyApplied: migrations.skipped,
                migrationFileCount: migrations.totalMigrationFiles,
              }
            : { remoteD1SmokeTests: smokeTests }),
        });
      } catch {
        if (runCreated) {
          try {
            await setRunState(db, claims.jti, "failed", migrationCount, now());
          } catch {
            // Do not replace the fail-closed response if auditing also fails.
          }
        }
        return response(500, { error: "STAGING_MIGRATION_FAILED_FAIL_CLOSED" });
      } finally {
        if (lockAcquired) {
          try {
            await releaseLock(db, lockOwner);
          } catch {
            // The lease expires if a release is unavailable.
          }
        }
      }
    },
  };
}

const migrator = createStagingMigrator();

export default {
  fetch(request, env) {
    return migrator.fetch(request, env);
  },
};
