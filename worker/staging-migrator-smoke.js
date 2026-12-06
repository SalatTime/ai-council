async function run(db, sql, ...values) {
  const statement = db.prepare(sql);
  const result = await (values.length ? statement.bind(...values) : statement).run();
  if (!result || result.success === false) throw new Error("STAGING_D1_WRITE_FAILED");
  return result;
}

async function all(db, sql, ...values) {
  const statement = db.prepare(sql);
  const result = await (values.length ? statement.bind(...values) : statement).all();
  if (!result || result.success === false || !Array.isArray(result.results)) {
    throw new Error("STAGING_D1_READ_FAILED");
  }
  return result.results;
}

async function first(db, sql, ...values) {
  const statement = db.prepare(sql);
  return (values.length ? statement.bind(...values) : statement).first();
}

function providerInsert(db, providerId, now) {
  return db.prepare(
    "INSERT INTO provider_controls (" +
    "provider_id,free_status,enabled,billing_verified,official_evidence_verified," +
    "registry_evidence_valid_until_ms,human_approved,trial_approved,trial_ends_at_ms," +
    "restrictions_acknowledged,paid_path_enabled,auto_recharge_enabled," +
    "card_required,card_present,dispatch_hold,updated_at_ms" +
    ") VALUES (?,'VERIFIED_FREE',1,1,1,?,1,0,NULL,0,0,0,0,0,0,?)",
  ).bind(providerId, now + 60 * 60 * 1000, now);
}

function providerModelInsert(db, providerId) {
  return db.prepare(
    "INSERT INTO provider_models (" +
    "provider_id,model_id,family_id,adapter_id,auth_mode,roles_csv,supports_public,enabled,priority," +
    "quota_unit,input_units_per_token,output_units_per_token" +
    ") VALUES (?,?,'zai','cloudflare-workers-ai','cloudflare_ai_binding'," +
    "'analysis,critique,alternative,answer',1,0,10,'micro_neurons',5500,36400)",
  ).bind(providerId, "@cf/zai-org/glm-4.7-flash");
}

function windowInsert(db, providerId, windowId, now, unit) {
  if (unit === "tokens") {
    return db.prepare(
      "INSERT INTO provider_quota_windows (" +
      "provider_id,window_id,quota_state,evidence_source,evidence_checked_at_ms," +
      "evidence_valid_until_ms,request_limit,token_limit,window_starts_at_ms,window_ends_at_ms" +
      ") VALUES (?,?,'available','provider_dashboard',?,?,100,10000,?,?)",
    ).bind(
      providerId,
      windowId,
      now - 1000,
      now + 60 * 60 * 1000,
      now - 1000,
      now + 60 * 60 * 1000,
    );
  }
  return db.prepare(
    "INSERT INTO provider_quota_windows (" +
    "provider_id,window_id,quota_state,evidence_source,evidence_checked_at_ms," +
    "evidence_valid_until_ms,request_limit,token_limit,window_starts_at_ms,window_ends_at_ms," +
    "quota_unit,unit_limit" +
    ") VALUES (?,?,'available','provider_dashboard',?,?,20,0,?,?,'micro_neurons',1000000000)",
  ).bind(
    providerId,
    windowId,
    now - 1000,
    now + 60 * 60 * 1000,
    now - 1000,
    now + 60 * 60 * 1000,
  );
}

export function buildSmokeSetupStatements(
  db,
  { tokenProvider, neuronProvider, tokenWindows, neuronWindows, now },
) {
  return [
    providerInsert(db, tokenProvider, now),
    providerInsert(db, neuronProvider, now),
    ...tokenWindows.map((id) => windowInsert(db, tokenProvider, id, now, "tokens")),
    ...neuronWindows.map((id) => windowInsert(db, neuronProvider, id, now, "micro_neurons")),
    providerModelInsert(db, neuronProvider),
  ];
}

function pendingLockDenial(error) {
  const messages = [
    error?.message,
    error?.cause?.message,
    error?.cause,
    error,
  ];
  return messages.some((value) =>
    String(value || "").includes("QUOTA_RESERVATION_PENDING_RECONCILIATION")
  );
}

export async function runInSixes(ids, operation) {
  const results = [];
  for (let start = 0; start < ids.length; start += 6) {
    const wave = ids.slice(start, start + 6);
    const settled = await Promise.allSettled(
      wave.map((id, offset) => operation(id, start + offset)),
    );
    results.push(...settled);
  }
  return results;
}

async function runTokenProbe(db, providerId, windowIds, now, suffix) {
  const ids = Array.from({ length: 12 }, (_, i) =>
    "staging-token-r-" + suffix + "-" + String(i).padStart(2, "0"));
  const attempts = await runInSixes(ids, async (id, index) => {
    await run(
      db,
      "INSERT INTO quota_reservations (" +
      "reservation_id,provider_id,window_id,estimated_tokens,status,created_at_ms,model_id,family_id" +
      ") VALUES (?,?,?,100,'reserved',?,'staging/test-token','staging-smoke-test')",
      id,
      providerId,
      windowIds[index % windowIds.length],
      now,
    );
    return id;
  });

  const accepted = attempts.filter((item) => item.status === "fulfilled");
  const blocked = attempts.filter((item) => item.status === "rejected" && pendingLockDenial(item.reason));
  const unexpected = attempts.filter((item) => item.status === "rejected" && !pendingLockDenial(item.reason));
  if (accepted.length !== 1 || blocked.length !== 11 || unexpected.length !== 0) {
    throw new Error("STAGING_TOKEN_CONCURRENCY_ASSERTION_FAILED");
  }

  const saved = await all(
    db,
    "SELECT reservation_id,status FROM quota_reservations WHERE provider_id=?",
    providerId,
  );
  if (saved.length !== 1 || saved[0].status !== "reserved") {
    throw new Error("STAGING_TOKEN_CONCURRENCY_STATE_FAILED");
  }

  const winner = saved[0].reservation_id;
  const transition = await db.batch([
    db.prepare(
      "UPDATE quota_reservations SET dispatch_started_at_ms=? " +
      "WHERE reservation_id=? AND status='reserved' AND dispatch_started_at_ms IS NULL",
    ).bind(now + 1, winner),
    db.prepare(
      "UPDATE quota_reservations SET status='unknown',terminal_reason='unknown_outcome',settled_at_ms=? " +
      "WHERE reservation_id=? AND provider_id=? AND status='reserved'",
    ).bind(now + 2, winner, providerId),
    db.prepare(
      "SELECT r.status,p.dispatch_hold,q.reserved_requests,q.reserved_tokens," +
      "(SELECT COUNT(*) FROM provider_audit_events a " +
      "WHERE a.event_id='quota-reservation:' || r.reservation_id || ':unknown') AS audit_count " +
      "FROM quota_reservations r " +
      "JOIN provider_controls p ON p.provider_id=r.provider_id " +
      "JOIN provider_quota_windows q ON q.provider_id=r.provider_id AND q.window_id=r.window_id " +
      "WHERE r.reservation_id=?",
    ).bind(winner),
  ]);
  if (
    !Array.isArray(transition) ||
    transition.length !== 3 ||
    transition.some((item) => !item || item.success === false) ||
    Number(transition[0]?.meta?.changes) !== 1 ||
    Number(transition[1]?.meta?.changes) !== 1
  ) {
    throw new Error("STAGING_TOKEN_UNKNOWN_TRANSITION_FAILED");
  }
  const check = transition[2]?.results?.[0];
  if (
    !check || check.status !== "unknown" ||
    Number(check.dispatch_hold) !== 1 ||
    Number(check.reserved_requests) !== 1 ||
    Number(check.reserved_tokens) !== 100 ||
    Number(check.audit_count) !== 1
  ) {
    throw new Error("STAGING_TOKEN_UNKNOWN_HOLD_ASSERTION_FAILED");
  }
  return { attempts: 12, accepted: 1, blocked: 11, unknownHoldVerified: true };
}

async function runNeuronProbe(db, providerId, windowIds, now, suffix) {
  const modelId = "@cf/zai-org/glm-4.7-flash";
  const familyId = "zai";

  const ids = Array.from({ length: 12 }, (_, i) =>
    "staging-neuron-r-" + suffix + "-" + String(i).padStart(2, "0"));
  const attempts = await runInSixes(ids, async (id, index) => {
    await run(
      db,
      "INSERT INTO quota_reservations (" +
      "reservation_id,provider_id,window_id,estimated_tokens,estimated_units,quota_unit," +
      "input_units_per_token,output_units_per_token,status,created_at_ms,model_id,family_id" +
      ") VALUES (?,?,?,5,100000,'micro_neurons',5500,36400,'reserved',?,?,?)",
      id,
      providerId,
      windowIds[index % windowIds.length],
      now,
      modelId,
      familyId,
    );
    return id;
  });

  const accepted = attempts.filter((item) => item.status === "fulfilled");
  const blocked = attempts.filter((item) => item.status === "rejected" && pendingLockDenial(item.reason));
  const unexpected = attempts.filter((item) => item.status === "rejected" && !pendingLockDenial(item.reason));
  if (accepted.length !== 1 || blocked.length !== 11 || unexpected.length !== 0) {
    throw new Error("STAGING_NEURON_CONCURRENCY_ASSERTION_FAILED");
  }

  const saved = await all(
    db,
    "SELECT reservation_id,status FROM quota_reservations WHERE provider_id=?",
    providerId,
  );
  if (saved.length !== 1 || saved[0].status !== "reserved") {
    throw new Error("STAGING_NEURON_CONCURRENCY_STATE_FAILED");
  }

  const winner = saved[0].reservation_id;
  await run(
    db,
    "UPDATE quota_reservations SET dispatch_started_at_ms=? " +
    "WHERE reservation_id=? AND status='reserved' AND dispatch_started_at_ms IS NULL",
    now + 10,
    winner,
  );

  let mismatchRejected = false;
  try {
    await run(
      db,
      "UPDATE quota_reservations SET status='settled',actual_tokens=5,actual_units=120199," +
      "input_tokens=2,output_tokens=3,settled_at_ms=? " +
      "WHERE reservation_id=? AND provider_id=? AND status='reserved'",
      now + 11,
      winner,
      providerId,
    );
  } catch {
    mismatchRejected = true;
  }
  if (!mismatchRejected) throw new Error("STAGING_NEURON_RATE_MISMATCH_NOT_REJECTED");

  const stillReserved = await first(
    db,
    "SELECT status FROM quota_reservations WHERE reservation_id=?",
    winner,
  );
  if (!stillReserved || stillReserved.status !== "reserved") {
    throw new Error("STAGING_NEURON_FAILED_SETTLEMENT_NOT_ROLLED_BACK");
  }

  const settlement = await db.batch([
    db.prepare(
      "UPDATE quota_reservations SET status='settled',actual_tokens=5,actual_units=120200," +
      "input_tokens=2,output_tokens=3,settled_at_ms=? " +
      "WHERE reservation_id=? AND provider_id=? AND status='reserved'",
    ).bind(now + 12, winner, providerId),
    db.prepare(
      "SELECT r.status,p.dispatch_hold,p.hold_reason,q.reserved_units,q.used_units," +
      "(SELECT COUNT(*) FROM provider_audit_events a " +
      "WHERE a.event_id='quota-reservation:' || r.reservation_id || ':settled') AS audit_count " +
      "FROM quota_reservations r " +
      "JOIN provider_controls p ON p.provider_id=r.provider_id " +
      "JOIN provider_quota_windows q ON q.provider_id=r.provider_id AND q.window_id=r.window_id " +
      "WHERE r.reservation_id=?",
    ).bind(winner),
  ]);
  if (
    !Array.isArray(settlement) ||
    settlement.length !== 2 ||
    settlement.some((item) => !item || item.success === false) ||
    Number(settlement[0]?.meta?.changes) !== 1
  ) {
    throw new Error("STAGING_NEURON_SETTLEMENT_BATCH_FAILED");
  }
  const check = settlement[1]?.results?.[0];
  if (
    !check || check.status !== "settled" ||
    Number(check.dispatch_hold) !== 1 ||
    check.hold_reason !== "resource_usage_exceeded_reservation" ||
    Number(check.reserved_units) !== 0 ||
    Number(check.used_units) !== 120200 ||
    Number(check.audit_count) !== 1
  ) {
    throw new Error("STAGING_NEURON_SETTLEMENT_ASSERTION_FAILED");
  }
  return {
    attempts: 12,
    accepted: 1,
    blocked: 11,
    mismatchRejected: true,
    actualUnits: 120200,
    overrunHoldVerified: true,
  };
}

const PROBE_TABLES = [
  "quota_reservations",
  "provider_audit_events",
  "provider_models",
  "provider_quota_windows",
  "provider_controls",
];

function probeDeleteStatements(db, where, values = []) {
  return PROBE_TABLES.map((table) => {
    const statement = db.prepare("DELETE FROM " + table + " WHERE " + where);
    return values.length ? statement.bind(...values) : statement;
  });
}

async function runDeleteBatch(db, statements) {
  const results = await db.batch(statements);
  if (
    !Array.isArray(results) ||
    results.length !== statements.length ||
    results.some((result) => result?.success === false)
  ) {
    throw new Error("STAGING_SMOKE_TEST_CLEANUP_FAILED");
  }
}

async function cleanupProbe(db, providerIds) {
  const statements = probeDeleteStatements(
    db,
    "provider_id IN (?, ?)",
    providerIds,
  );
  // Keep cleanup within the smoke invocation's strict D1 query budget.
  // If the atomic batch fails, the next invocation's stale-probe cleanup
  // retries these reserved synthetic prefixes before starting new probes.
  await runDeleteBatch(db, statements);
}

const ATOMICITY_PROBE_TABLE = "__ai_council_batch_rollback_probe";
const ATOMICITY_PROBE_LEDGER = "__ai_council_batch_rollback_probe.sql";

async function cleanupStaleProbeRows(db) {
  const prefixWhere =
    "provider_id LIKE 'staging-token-probe-%' " +
    "OR provider_id LIKE 'staging-neuron-probe-%'";
  const statements = [
    ...probeDeleteStatements(db, prefixWhere),
    db.prepare("DROP TABLE IF EXISTS " + ATOMICITY_PROBE_TABLE),
    db.prepare("DELETE FROM d1_migrations WHERE name=?").bind(ATOMICITY_PROBE_LEDGER),
  ];
  await runDeleteBatch(db, statements);
}

async function verifyD1BatchRollback(db) {
  let rollbackVerified = false;
  try {
    let batchFailed = false;
    try {
      const results = await db.batch([
        db.prepare(
          "CREATE TABLE " + ATOMICITY_PROBE_TABLE +
          " (id INTEGER PRIMARY KEY)",
        ),
        db.prepare(
          "INSERT INTO " + ATOMICITY_PROBE_TABLE + " (id) VALUES (1)",
        ),
        db.prepare(
          "INSERT INTO d1_migrations (name) VALUES (?)",
        ).bind(ATOMICITY_PROBE_LEDGER),
        db.prepare(
          "INSERT INTO " + ATOMICITY_PROBE_TABLE + " (id) VALUES (1)",
        ),
      ]);
      batchFailed = !Array.isArray(results) ||
        results.some((item) => item?.success === false);
    } catch {
      batchFailed = true;
    }
    if (!batchFailed) {
      throw new Error("STAGING_D1_BATCH_FAILURE_NOT_REJECTED");
    }

    const residue = await first(
      db,
      "SELECT " +
      "EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?) AS table_exists, " +
      "EXISTS(SELECT 1 FROM d1_migrations WHERE name=?) AS ledger_exists",
      ATOMICITY_PROBE_TABLE,
      ATOMICITY_PROBE_LEDGER,
    );
    if (
      !residue ||
      Number(residue.table_exists) !== 0 ||
      Number(residue.ledger_exists) !== 0
    ) {
      throw new Error("STAGING_D1_BATCH_ROLLBACK_NOT_ATOMIC");
    }
    rollbackVerified = true;
  } finally {
    // Also removes a partially created probe if the D1 implementation behaves
    // unexpectedly. The next invocation repeats this cleanup if it was killed.
    const cleanup = await db.batch([
      db.prepare("DROP TABLE IF EXISTS " + ATOMICITY_PROBE_TABLE),
      db.prepare("DELETE FROM d1_migrations WHERE name=?").bind(ATOMICITY_PROBE_LEDGER),
    ]);
    if (
      !Array.isArray(cleanup) ||
      cleanup.length !== 2 ||
      cleanup.some((item) => item?.success === false)
    ) {
      throw new Error("STAGING_D1_ATOMICITY_PROBE_CLEANUP_FAILED");
    }
  }
  return rollbackVerified;
}

export async function runStagingD1SmokeTests(db, now = Date.now()) {
  if (!db || typeof db.prepare !== "function" ||
      typeof db.batch !== "function") {
    throw new TypeError("A D1 binding is required.");
  }

  // Recover artifacts left by a terminated Worker invocation before starting
  // a new probe. The reserved prefixes are exclusive to these synthetic rows.
  await cleanupStaleProbeRows(db);

  const suffix = crypto.randomUUID().replaceAll("-", "");
  const tokenProvider = "staging-token-probe-" + suffix;
  const neuronProvider = "staging-neuron-probe-" + suffix;
  const tokenWindows = ["token-a-" + suffix, "token-b-" + suffix];
  const neuronWindows = ["neuron-a-" + suffix, "neuron-b-" + suffix];

  let result;
  try {
    const batchRollbackVerified = await verifyD1BatchRollback(db);
    const setupStatements = buildSmokeSetupStatements(db, {
      tokenProvider,
      neuronProvider,
      tokenWindows,
      neuronWindows,
      now,
    });
    const setupResults = await db.batch(setupStatements);
    if (
      !Array.isArray(setupResults) ||
      setupResults.length !== setupStatements.length ||
      setupResults.some((item) => item?.success === false)
    ) {
      throw new Error("STAGING_SMOKE_TEST_SETUP_FAILED");
    }

    const token = await runTokenProbe(db, tokenProvider, tokenWindows, now, suffix);
    const neurons = await runNeuronProbe(db, neuronProvider, neuronWindows, now, suffix);
    result = {
      batchRollbackVerified,
      tokenConcurrency: token,
      microNeuronConcurrency: neurons,
    };
  } finally {
    // This also runs for ordinary assertion/SQL errors. If the isolate is
    // terminated, cleanupStaleProbeRows handles the unique prefixes next run.
    await cleanupProbe(db, [tokenProvider, neuronProvider]);
  }

  return result;
}
