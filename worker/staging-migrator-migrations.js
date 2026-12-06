import { readBodyLimited, timedFetch } from "./staging-migrator-auth.js";

const REPOSITORY = "SalatTime/ai-council";
const MAX_TREE_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_FILES = 128;
const MAX_STATEMENTS = 100;

export function splitSqlStatements(sql) {
  if (typeof sql !== "string" || !sql.trim()) {
    throw new TypeError("Migration SQL must be non-empty.");
  }
  const output = [];
  let current = "";
  let state = "normal";
  let trigger = false;
  let triggerBody = false;
  let caseDepth = 0;
  let initialWords = [];

  function word(value) {
    const upper = value.toUpperCase();
    if (initialWords.length < 3) initialWords.push(upper);
    if (!trigger && initialWords[0] === "CREATE") {
      trigger =
        initialWords[1] === "TRIGGER" ||
        (["TEMP", "TEMPORARY"].includes(initialWords[1]) &&
          initialWords[2] === "TRIGGER");
    }
    if (!trigger) return;
    if (!triggerBody) {
      if (upper === "BEGIN") triggerBody = true;
    } else if (upper === "CASE") {
      caseDepth += 1;
    } else if (upper === "END") {
      if (caseDepth > 0) caseDepth -= 1;
      else trigger = false;
    }
  }

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (["single", "double", "backtick"].includes(state)) {
      current += ch;
      const quote = state === "single" ? "'" :
        state === "double" ? '"' : String.fromCharCode(96);
      if (ch === quote) {
        if (next === quote) {
          current += next;
          i += 1;
        } else state = "normal";
      }
      continue;
    }
    if (state === "bracket") {
      current += ch;
      if (ch === "]") state = "normal";
      continue;
    }
    if (state === "line") {
      current += ch;
      if (ch === "\n") state = "normal";
      continue;
    }
    if (state === "block") {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        i += 1;
        state = "normal";
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      current += ch + next;
      i += 1;
      state = "line";
      continue;
    }
    if (ch === "/" && next === "*") {
      current += ch + next;
      i += 1;
      state = "block";
      continue;
    }
    if (ch === "'") { current += ch; state = "single"; continue; }
    if (ch === '"') { current += ch; state = "double"; continue; }
    if (ch.charCodeAt(0) === 96) { current += ch; state = "backtick"; continue; }
    if (ch === "[") { current += ch; state = "bracket"; continue; }

    if (/[A-Za-z_]/.test(ch)) {
      let value = ch;
      while (i + 1 < sql.length && /[A-Za-z0-9_]/.test(sql[i + 1])) {
        value += sql[++i];
      }
      current += value;
      word(value);
      continue;
    }

    if (ch === ";" && !trigger) {
      current += ch;
      if (current.trim() && initialWords.length) output.push(current.trim());
      current = "";
      initialWords = [];
      triggerBody = false;
      caseDepth = 0;
      continue;
    }
    current += ch;
  }

  if (["single", "double", "backtick", "bracket", "block"].includes(state)) {
    throw new Error("MIGRATION_SQL_UNTERMINATED_TOKEN");
  }
  if (trigger || triggerBody) throw new Error("MIGRATION_SQL_UNTERMINATED_TRIGGER");
  if (current.trim() && initialWords.length) output.push(current.trim());
  return output;
}

function firstKeyword(statement) {
  const cleaned = statement
    .replace(/^\s*(?:--[^\n]*(?:\n|$)\s*|\/\*[\s\S]*?\*\/\s*)*/g, "")
    .trimStart();
  return /^([A-Za-z]+)/.exec(cleaned)?.[1]?.toUpperCase() || "";
}

export function validateMigrationSql(sql) {
  const statements = splitSqlStatements(sql);
  if (!statements.length || statements.length > MAX_STATEMENTS) {
    throw new Error("MIGRATION_STATEMENT_COUNT_INVALID");
  }
  const lower = sql.toLowerCase();
  for (const name of [
    "d1_migrations",
    "staging_migration_runs",
    "staging_migration_lock",
    "staging_migration_hashes",
    "__ai_council_staging_guard",
  ]) {
    if (lower.includes(name)) throw new Error("MIGRATION_CONTROL_TABLE_FORBIDDEN");
  }
  const allowed = new Set(["CREATE", "ALTER", "DROP", "INSERT", "UPDATE", "DELETE"]);
  for (const statement of statements) {
    if (!allowed.has(firstKeyword(statement))) {
      throw new Error("MIGRATION_STATEMENT_TYPE_FORBIDDEN");
    }
  }
  return statements;
}

async function fetchJson(fetchImpl, url, limit) {
  const response = await timedFetch(
    fetchImpl,
    url,
    {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "ai-council-staging-migrator",
      },
    },
    10_000,
  );
  if (!response.ok) throw new Error("GITHUB_SOURCE_UNAVAILABLE");
  return JSON.parse(await readBodyLimited(response, limit));
}

export async function discoverMigrationFiles(fetchImpl, commitSha) {
  const url = "https://api.github.com/repos/" + REPOSITORY +
    "/git/trees/" + commitSha + "?recursive=1";
  const tree = await fetchJson(fetchImpl, url, MAX_TREE_BYTES);
  if (!tree || tree.truncated === true || !Array.isArray(tree.tree)) {
    throw new Error("GITHUB_MIGRATION_TREE_INVALID");
  }

  const entries = tree.tree.filter((entry) =>
    entry?.type === "blob" &&
    typeof entry.path === "string" &&
    entry.path.startsWith("migrations/") &&
    entry.path.endsWith(".sql")
  );
  if (entries.length < 1 || entries.length > MAX_FILES) {
    throw new Error("GITHUB_MIGRATION_LIST_INVALID");
  }

  const files = entries.map((entry) => {
    const match = /^migrations\/(\d{4}_[a-z0-9_]+\.sql)$/.exec(entry.path);
    if (!match) throw new Error("GITHUB_MIGRATION_FILENAME_INVALID");
    if (!Number.isSafeInteger(entry.size) || entry.size < 1 ||
        entry.size > MAX_FILE_BYTES) {
      throw new Error("GITHUB_MIGRATION_SIZE_INVALID");
    }
    return { name: match[1], path: entry.path, size: entry.size };
  }).sort((a, b) => a.name.localeCompare(b.name));

  let expectedVersion = 1;
  for (const file of files) {
    // 0012 is intentionally reserved for P3 engine/session identity.
    if (expectedVersion === 12) expectedVersion = 13;
    const prefix = String(expectedVersion).padStart(4, "0") + "_";
    if (!file.name.startsWith(prefix)) {
      throw new Error("GITHUB_MIGRATION_SEQUENCE_GAP");
    }
    expectedVersion += 1;
  }
  return files;
}

async function fetchMigration(fetchImpl, commitSha, file) {
  const url = "https://raw.githubusercontent.com/" + REPOSITORY +
    "/" + commitSha + "/" + file.path;
  const response = await timedFetch(
    fetchImpl,
    url,
    { method: "GET", headers: { accept: "text/plain" } },
    10_000,
  );
  if (!response.ok) throw new Error("GITHUB_MIGRATION_UNAVAILABLE");
  const sql = await readBodyLimited(response, MAX_FILE_BYTES);
  if (!sql.trim()) throw new Error("GITHUB_MIGRATION_EMPTY");
  return sql;
}

async function allRows(db, sql, ...values) {
  const statement = db.prepare(sql);
  const result = await (values.length ? statement.bind(...values) : statement).all();
  if (!result || result.success === false || !Array.isArray(result.results)) {
    throw new Error("STAGING_D1_READ_FAILED");
  }
  return result.results;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function readMigrationState(db, files, allowMissingTables = false) {
  let tableRows;
  if (allowMissingTables) {
    tableRows = await allRows(
      db,
      "SELECT name FROM sqlite_master WHERE type='table' " +
      "AND name IN ('d1_migrations','staging_migration_hashes')",
    );
  } else {
    tableRows = [
      { name: "d1_migrations" },
      { name: "staging_migration_hashes" },
    ];
  }
  const tableNames = new Set(tableRows.map((row) => row.name));
  const ledger = tableNames.has("d1_migrations")
    ? await allRows(db, "SELECT name FROM d1_migrations")
    : [];
  const hashRows = tableNames.has("staging_migration_hashes")
    ? await allRows(db, "SELECT name,sha256 FROM staging_migration_hashes")
    : [];

  const appliedNames = new Set(ledger.map((row) => row.name));
  const allowedNames = new Set(files.map((file) => file.name));
  for (const name of appliedNames) {
    if (!allowedNames.has(name)) throw new Error("UNKNOWN_D1_MIGRATION_LEDGER_ENTRY");
  }

  const hashes = new Map();
  for (const row of hashRows) {
    if (
      typeof row.name !== "string" ||
      !appliedNames.has(row.name) ||
      typeof row.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.sha256) ||
      hashes.has(row.name)
    ) {
      throw new Error("STAGING_MIGRATION_HASH_LEDGER_INVALID");
    }
    hashes.set(row.name, row.sha256);
  }
  for (const name of appliedNames) {
    if (!hashes.has(name)) {
      throw new Error("STAGING_MIGRATION_HASH_MISSING_FOR_APPLIED_FILE");
    }
  }
  return { appliedNames, hashes };
}

async function validateAndHashMigration(fetchImpl, commitSha, file, totalBytes) {
  const sql = await fetchMigration(fetchImpl, commitSha, file);
  const nextTotal = totalBytes + new TextEncoder().encode(sql).byteLength;
  if (nextTotal > MAX_TOTAL_BYTES) throw new Error("GITHUB_MIGRATION_TOTAL_SIZE_INVALID");
  const statements = validateMigrationSql(sql);
  const sha256 = await sha256Hex(sql);
  return { sql, statements, sha256, totalBytes: nextTotal };
}

export async function planMigrations(db, fetchImpl, commitSha) {
  const files = await discoverMigrationFiles(fetchImpl, commitSha);
  const { appliedNames, hashes } = await readMigrationState(db, files, true);
  const pending = [];
  const alreadyApplied = [];
  let totalBytes = 0;
  let totalStatements = 0;

  for (const file of files) {
    const checked = await validateAndHashMigration(
      fetchImpl,
      commitSha,
      file,
      totalBytes,
    );
    totalBytes = checked.totalBytes;
    totalStatements += checked.statements.length;

    if (appliedNames.has(file.name)) {
      if (hashes.get(file.name) !== checked.sha256) {
        throw new Error("STAGING_MIGRATION_CONTENT_HASH_MISMATCH");
      }
      alreadyApplied.push(file.name);
    } else {
      pending.push({
        name: file.name,
        sha256: checked.sha256,
        statementCount: checked.statements.length,
      });
    }
  }

  return {
    commitSha,
    totalMigrationFiles: files.length,
    alreadyApplied,
    pending,
    totalStatements,
    totalBytes,
    writeOperations: 0,
  };
}

export async function applyMigrations(db, fetchImpl, commitSha) {
  const files = await discoverMigrationFiles(fetchImpl, commitSha);
  const { appliedNames, hashes } = await readMigrationState(db, files);

  const applied = [];
  const skipped = [];
  let totalBytes = 0;
  for (const file of files) {
    const checked = await validateAndHashMigration(
      fetchImpl,
      commitSha,
      file,
      totalBytes,
    );
    totalBytes = checked.totalBytes;

    if (appliedNames.has(file.name)) {
      if (hashes.get(file.name) !== checked.sha256) {
        throw new Error("STAGING_MIGRATION_CONTENT_HASH_MISMATCH");
      }
      skipped.push(file.name);
      continue;
    }

    const batch = checked.statements.map((statement) => db.prepare(statement));
    batch.push(
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(file.name),
      db.prepare(
        "INSERT INTO staging_migration_hashes (name,sha256) VALUES (?,?)",
      ).bind(file.name, checked.sha256),
    );

    const result = await db.batch(batch);
    if (
      !Array.isArray(result) ||
      result.length !== batch.length ||
      result.some((item) => item?.success === false)
    ) {
      throw new Error("STAGING_MIGRATION_BATCH_FAILED");
    }
    applied.push(file.name);
  }
  return { applied, skipped, totalMigrationFiles: files.length, totalBytes };
}

export async function verifyFinalSchema(db) {
  const result = await db.prepare(
    "SELECT name, type FROM sqlite_master WHERE type IN ('table','trigger')",
  ).all();
  if (!result || !Array.isArray(result.results)) {
    throw new Error("STAGING_SCHEMA_READ_FAILED");
  }
  const found = new Set(result.results.map((row) => row.type + ":" + row.name));
  const required = [
    "table:provider_controls",
    "table:provider_quota_windows",
    "table:quota_reservations",
    "table:provider_models",
    "table:provider_audit_events",
    "table:d1_migrations",
    "table:staging_migration_hashes",
    "trigger:provider_controls_free_only_insert",
    "trigger:provider_controls_free_only_update",
    "trigger:quota_reservations_no_parallel_pending",
    "trigger:quota_reservations_after_unknown_audit",
    "trigger:quota_reservations_validate_unit_settlement",
    "trigger:quota_reservations_after_unit_overrun",
    "trigger:provider_models_auth_mode_insert",
    "trigger:provider_models_auth_mode_update",
  ];
  if (required.some((name) => !found.has(name))) {
    throw new Error("STAGING_SCHEMA_VERIFICATION_FAILED");
  }
  try {
    await db.prepare("SELECT auth_mode FROM provider_models LIMIT 0").all();
  } catch {
    throw new Error("STAGING_PROVIDER_AUTH_MODE_SCHEMA_MISSING");
  }
  try {
    await db.prepare("SELECT privacy_exception_acknowledged FROM provider_controls LIMIT 0").all();
  } catch {
    throw new Error("STAGING_PROVIDER_PRIVACY_EXCEPTION_SCHEMA_MISSING");
  }
  try {
    await db.prepare("SELECT privacy_mode FROM provider_models LIMIT 0").all();
  } catch {
    throw new Error("STAGING_PROVIDER_PRIVACY_MODE_SCHEMA_MISSING");
  }
  return {
    tables: result.results.filter((row) => row.type === "table").length,
    triggers: result.results.filter((row) => row.type === "trigger").length,
    providerAuthMode: "verified",
  };
}
