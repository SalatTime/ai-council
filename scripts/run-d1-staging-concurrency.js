#!/usr/bin/env node
/**
 * Destructive test fixture limited to a D1 database named exactly
 * "ai-council-staging". Never point this script at the live project database.
 *
 * Required environment:
 *   CLOUDFLARE_API_TOKEN
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_D1_STAGING_DATABASE_ID
 *
 * Requires all migrations 0001-0009 to be applied to the staging DB.
 */
import { randomUUID } from "node:crypto";

const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const DATABASE_ID = process.env.CLOUDFLARE_D1_STAGING_DATABASE_ID;
const DATABASE_NAME = "ai-council-staging";
const CONCURRENCY = 12;
const now = Date.now();
const suffix = randomUUID().replaceAll("-", "");
const providerId = "staging-probe-" + suffix;
const windowIds = ["probe-a-" + suffix, "probe-b-" + suffix];
const neuronProviderId = "staging-neuron-probe-" + suffix;
const neuronWindowIds = ["neuron-a-" + suffix, "neuron-b-" + suffix];
const neuronReservationIds = Array.from(
  { length: CONCURRENCY },
  (_, index) => "probe-neuron-r-" + suffix + "-" + String(index).padStart(2, "0"),
);
const neuronModelId = "@cf/zai-org/glm-4.7-flash";
const neuronFamilyId = "zai";
const reservationIds = Array.from(
  { length: CONCURRENCY },
  (_, index) => "probe-r-" + suffix + "-" + String(index).padStart(2, "0"),
);

function required(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Missing required environment variable: " + name);
  }
  return value.trim();
}

const token = required(TOKEN, "CLOUDFLARE_API_TOKEN");
const accountId = required(ACCOUNT_ID, "CLOUDFLARE_ACCOUNT_ID");
const databaseId = required(DATABASE_ID, "CLOUDFLARE_D1_STAGING_DATABASE_ID");

const baseUrl =
  "https://api.cloudflare.com/client/v4/accounts/" +
  encodeURIComponent(accountId) + "/d1/database/" +
  encodeURIComponent(databaseId);

async function readJson(response) {
  const raw = await response.text();
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Cloudflare API returned non-JSON data (HTTP " + response.status + ").");
  }
  return value;
}

async function apiGet(path) {
  const response = await fetch(baseUrl + path, {
    headers: { authorization: "Bearer " + token },
  });
  const body = await readJson(response);
  if (!response.ok || body.success !== true) {
    throw new Error("Cloudflare metadata request failed (HTTP " + response.status + ").");
  }
  return body.result;
}

async function query(sql, params = []) {
  const response = await fetch(baseUrl + "/query", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ sql, params: params.map((value) => String(value)) }),
  });
  const body = await readJson(response);
  if (!response.ok || body.success !== true || !Array.isArray(body.result)) {
    const detail = JSON.stringify({ errors: body.errors || [], messages: body.messages || [], result: body.result || [] });
    const error = new Error(
      "D1 query failed (HTTP " + response.status + "): " + detail.slice(0, 1000),
    );
    error.apiResponse = body;
    throw error;
  }
  const first = body.result[0];
  if (!first || first.success !== true) {
    const detail = JSON.stringify({ statement: first, errors: body.errors || [], messages: body.messages || [] });
    const error = new Error("D1 statement failed: " + detail.slice(0, 1000));
    error.apiResponse = body;
    throw error;
  }
  return first;
}

function rows(result) {
  return Array.isArray(result.results) ? result.results : [];
}

async function verifySchema() {
  const triggerResult = await query(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (" +
    "'quota_reservations_no_parallel_pending'," +
    "'quota_reservations_after_unknown'," +
    "'quota_reservations_after_unknown_audit'," +
    "'quota_reservations_validate_update'," +
    "'quota_reservations_validate_unit_settlement'," +
    "'quota_reservations_after_unit_overrun')",
  );
  const found = new Set(rows(triggerResult).map((row) => row.name));
  for (const expected of [
    "quota_reservations_no_parallel_pending",
    "quota_reservations_after_unknown",
    "quota_reservations_after_unknown_audit",
    "quota_reservations_validate_update",
    "quota_reservations_validate_unit_settlement",
    "quota_reservations_after_unit_overrun",
  ]) {
    if (!found.has(expected)) {
      throw new Error("Required migration trigger is missing: " + expected);
    }
  }

  const columnsResult = await query("SELECT name FROM pragma_table_info('quota_reservations')");
  const columns = new Set(rows(columnsResult).map((row) => row.name));
  for (const expected of [
    "model_id", "family_id", "dispatch_started_at_ms", "terminal_reason",
    "quota_unit", "estimated_units", "actual_units",
    "input_units_per_token", "output_units_per_token",
  ]) {
    if (!columns.has(expected)) {
      throw new Error("Required migration column is missing: " + expected);
    }
  }

  const windowColumnsResult = await query("SELECT name FROM pragma_table_info('provider_quota_windows')");
  const windowColumns = new Set(rows(windowColumnsResult).map((row) => row.name));
  for (const expected of ["quota_unit", "unit_limit", "used_units", "reserved_units"]) {
    if (!windowColumns.has(expected)) {
      throw new Error("Required migration column is missing: " + expected);
    }
  }

  const modelColumnsResult = await query("SELECT name FROM pragma_table_info('provider_models')");
  const modelColumns = new Set(rows(modelColumnsResult).map((row) => row.name));
  for (const expected of ["quota_unit", "input_units_per_token", "output_units_per_token"]) {
    if (!modelColumns.has(expected)) {
      throw new Error("Required migration column is missing: " + expected);
    }
  }
}

async function seedFixture() {
  await query(
    "INSERT INTO provider_controls (" +
      "provider_id,free_status,enabled,billing_verified,official_evidence_verified," +
      "registry_evidence_valid_until_ms,human_approved,trial_approved,trial_ends_at_ms," +
      "restrictions_acknowledged,paid_path_enabled,auto_recharge_enabled," +
      "card_required,card_present,dispatch_hold,updated_at_ms" +
    ") VALUES (?,'VERIFIED_FREE',1,1,1,?,1,0,NULL,0,0,0,0,0,0,?)",
    [providerId, now + 60 * 60 * 1000, now],
  );

  for (const windowId of windowIds) {
    await query(
      "INSERT INTO provider_quota_windows (" +
        "provider_id,window_id,quota_state,evidence_source,evidence_checked_at_ms," +
        "evidence_valid_until_ms,request_limit,token_limit,window_starts_at_ms,window_ends_at_ms" +
      ") VALUES (?,?,'available','provider_dashboard',?,?,10,10000,?,?)",
      [providerId, windowId, now - 1000, now + 60 * 60 * 1000, now - 1000, now + 60 * 60 * 1000],
    );
  }

  await query(
    "INSERT INTO provider_controls (" +
      "provider_id,free_status,enabled,billing_verified,official_evidence_verified," +
      "registry_evidence_valid_until_ms,human_approved,trial_approved,trial_ends_at_ms," +
      "restrictions_acknowledged,paid_path_enabled,auto_recharge_enabled," +
      "card_required,card_present,dispatch_hold,updated_at_ms" +
    ") VALUES (?,'VERIFIED_FREE',1,1,1,?,1,0,NULL,0,0,0,0,0,0,?)",
    [neuronProviderId, now + 60 * 60 * 1000, now],
  );

  for (const windowId of neuronWindowIds) {
    await query(
      "INSERT INTO provider_quota_windows (" +
        "provider_id,window_id,quota_state,evidence_source,evidence_checked_at_ms," +
        "evidence_valid_until_ms,request_limit,token_limit,window_starts_at_ms,window_ends_at_ms," +
        "quota_unit,unit_limit" +
      ") VALUES (?,?,'available','provider_dashboard',?,?,20,0,?,?,'micro_neurons',10000000000)",
      [neuronProviderId, windowId, now - 1000, now + 60 * 60 * 1000, now - 1000, now + 60 * 60 * 1000],
    );
  }

  await query(
    "INSERT INTO provider_models (" +
      "provider_id,model_id,family_id,adapter_id,roles_csv,supports_public,enabled,priority," +
      "quota_unit,input_units_per_token,output_units_per_token" +
    ") VALUES (?,?,?,'cloudflare-workers-ai','analysis,critique,alternative,answer',1,0,10," +
      "'micro_neurons',5500,36400)",
    [neuronProviderId, neuronModelId, neuronFamilyId],
  );
}

async function cleanupFixture() {
  // Keep the dependency order, but attempt every cleanup even if one fails.
  // This avoids abandoning later synthetic rows after a partial cleanup error.
  const statements = [
    ["DELETE FROM quota_reservations WHERE provider_id=?", [providerId]],
    ["DELETE FROM quota_reservations WHERE provider_id=?", [neuronProviderId]],
    ["DELETE FROM provider_audit_events WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_audit_events WHERE provider_id=?", [neuronProviderId]],
    ["DELETE FROM provider_models WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_models WHERE provider_id=?", [neuronProviderId]],
    ["DELETE FROM provider_quota_windows WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_quota_windows WHERE provider_id=?", [neuronProviderId]],
    ["DELETE FROM provider_controls WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_controls WHERE provider_id=?", [neuronProviderId]],
  ];
  const failures = [];
  for (const [sql, params] of statements) {
    try {
      await query(sql, params);
    } catch (error) {
      failures.push(String(error?.message || error));
    }
  }
  if (failures.length > 0) {
    throw new Error("Synthetic fixture cleanup incomplete: " + failures.join(" | ").slice(0, 1200));
  }
}

async function main() {
  let fixtureStarted = false;
  let primaryError = null;
  try {
    const metadata = await apiGet("");
    if (metadata.name !== DATABASE_NAME) {
      throw new Error(
        "Safety stop: database name must be exactly '" + DATABASE_NAME +
        "'; received '" + String(metadata.name) + "'. No test rows were created.",
      );
    }

    await verifySchema();
    fixtureStarted = true;
    await seedFixture();

    // allSettled is deliberate: never begin fixture cleanup while another
    // concurrent D1 write might still be in flight after an early rejection.
    const attemptResults = await Promise.allSettled(reservationIds.map(async (reservationId, index) => {
      const windowId = windowIds[index % windowIds.length];
      try {
        await query(
          "INSERT INTO quota_reservations (" +
            "reservation_id,provider_id,window_id,estimated_tokens,status,created_at_ms,model_id,family_id" +
          ") VALUES (?,?,?,100,'reserved',?,'test/staging-model','test-only-family')",
          [reservationId, providerId, windowId, now],
        );
        return { reservationId, windowId, outcome: "inserted" };
      } catch (error) {
        const message = String(error.message || error);
        if (message.includes("QUOTA_RESERVATION_PENDING_RECONCILIATION")) {
          return { reservationId, windowId, outcome: "blocked_pending" };
        }
        throw error;
      }
    }));
    const failedAttempts = attemptResults.filter((item) => item.status === "rejected");
    if (failedAttempts.length > 0) {
      throw new AggregateError(
        failedAttempts.map((item) => item.reason),
        "One or more concurrent staging D1 inserts failed unexpectedly.",
      );
    }
    const attempts = attemptResults.map((item) => item.value);

    const saved = await query(
      "SELECT reservation_id,window_id,status FROM quota_reservations WHERE provider_id=?",
      [providerId],
    );
    const savedRows = rows(saved);
    if (savedRows.length !== 1 || savedRows[0].status !== "reserved") {
      throw new Error(
        "Concurrency assertion failed: expected exactly one pending reservation, found " +
        savedRows.length + ".",
      );
    }

    const insertedCount = attempts.filter((item) => item.outcome === "inserted").length;
    const blockedCount = attempts.filter((item) => item.outcome === "blocked_pending").length;
    if (insertedCount !== 1 || blockedCount !== CONCURRENCY - 1) {
      throw new Error(
        "Concurrency assertion failed: inserted=" + insertedCount +
        ", blocked=" + blockedCount + ". Expected one insert and " +
        (CONCURRENCY - 1) + " pending-lock denials.",
      );
    }

    const winner = savedRows[0];
    await query(
      "UPDATE quota_reservations SET dispatch_started_at_ms=? " +
      "WHERE reservation_id=? AND status='reserved' AND dispatch_started_at_ms IS NULL",
      [now + 1, winner.reservation_id],
    );
    await query(
      "UPDATE quota_reservations SET status='unknown',terminal_reason='unknown_outcome',settled_at_ms=? " +
      "WHERE reservation_id=? AND provider_id=? AND status='reserved'",
      [now + 2, winner.reservation_id, providerId],
    );

    const verification = await query(
      "SELECT r.status,p.dispatch_hold,q.reserved_requests,q.reserved_tokens," +
        "(SELECT COUNT(*) FROM provider_audit_events a " +
          "WHERE a.event_id='quota-reservation:' || r.reservation_id || ':unknown') AS audit_count " +
      "FROM quota_reservations r " +
      "JOIN provider_controls p ON p.provider_id=r.provider_id " +
      "JOIN provider_quota_windows q ON q.provider_id=r.provider_id AND q.window_id=r.window_id " +
      "WHERE r.reservation_id=?",
      [winner.reservation_id],
    );
    const result = rows(verification)[0];
    if (
      !result ||
      result.status !== "unknown" ||
      Number(result.dispatch_hold) !== 1 ||
      Number(result.reserved_requests) !== 1 ||
      Number(result.reserved_tokens) !== 100 ||
      Number(result.audit_count) !== 1
    ) {
      throw new Error("Fail-closed unknown/hold/audit assertion failed.");
    }

    // Repeat the same cross-window lock test with the distinct micro-Neuron unit.
    const neuronResults = await Promise.allSettled(neuronReservationIds.map(async (reservationId, index) => {
      const windowId = neuronWindowIds[index % neuronWindowIds.length];
      try {
        await query(
          "INSERT INTO quota_reservations (" +
            "reservation_id,provider_id,window_id,estimated_tokens,estimated_units,quota_unit," +
            "input_units_per_token,output_units_per_token,status,created_at_ms,model_id,family_id" +
          ") VALUES (?,?,?,522,18691800,'micro_neurons',5500,36400,'reserved',?,?,?)",
          [reservationId, neuronProviderId, windowId, now, neuronModelId, neuronFamilyId],
        );
        return { reservationId, windowId, outcome: "inserted" };
      } catch (error) {
        const message = String(error.message || error);
        if (message.includes("QUOTA_RESERVATION_PENDING_RECONCILIATION")) {
          return { reservationId, windowId, outcome: "blocked_pending" };
        }
        throw error;
      }
    }));
    const neuronFailures = neuronResults.filter((item) => item.status === "rejected");
    if (neuronFailures.length > 0) {
      throw new AggregateError(
        neuronFailures.map((item) => item.reason),
        "One or more concurrent micro-Neuron D1 inserts failed unexpectedly.",
      );
    }
    const neuronAttempts = neuronResults.map((item) => item.value);
    const neuronSaved = rows(await query(
      "SELECT reservation_id,window_id,status FROM quota_reservations WHERE provider_id=?",
      [neuronProviderId],
    ));
    const neuronInserted = neuronAttempts.filter((item) => item.outcome === "inserted").length;
    const neuronBlocked = neuronAttempts.filter((item) => item.outcome === "blocked_pending").length;
    if (
      neuronSaved.length !== 1 ||
      neuronSaved[0].status !== "reserved" ||
      neuronInserted !== 1 ||
      neuronBlocked !== CONCURRENCY - 1
    ) {
      throw new Error(
        "Micro-Neuron concurrency assertion failed: saved=" + neuronSaved.length +
        ", inserted=" + neuronInserted + ", blocked=" + neuronBlocked + ".",
      );
    }

    const neuronWinner = neuronSaved[0];
    await query(
      "UPDATE quota_reservations SET dispatch_started_at_ms=? " +
      "WHERE reservation_id=? AND status='reserved' AND dispatch_started_at_ms IS NULL",
      [now + 10, neuronWinner.reservation_id],
    );

    let rejectedWrongSettlement = false;
    try {
      await query(
        "UPDATE quota_reservations SET status='settled',actual_tokens=5,actual_units=120199," +
        "input_tokens=2,output_tokens=3,settled_at_ms=?,terminal_reason='quota_settlement' " +
        "WHERE reservation_id=? AND provider_id=? AND status='reserved'",
        [now + 11, neuronWinner.reservation_id, neuronProviderId],
      );
    } catch (error) {
      if (String(error.message || error).includes("RESOURCE_UNIT_ACTUAL_USAGE_MISMATCH")) {
        rejectedWrongSettlement = true;
      } else {
        throw error;
      }
    }
    if (!rejectedWrongSettlement) {
      throw new Error("D1 accepted a micro-Neuron settlement with incorrect charged units.");
    }

    const afterWrongSettle = rows(await query(
      "SELECT status,actual_units FROM quota_reservations WHERE reservation_id=?",
      [neuronWinner.reservation_id],
    ))[0];
    if (!afterWrongSettle || afterWrongSettle.status !== "reserved" || afterWrongSettle.actual_units !== null) {
      throw new Error("Rejected Neuron settlement did not leave the reservation safely pending.");
    }

    await query(
      "UPDATE quota_reservations SET status='settled',actual_tokens=5,actual_units=120200," +
      "input_tokens=2,output_tokens=3,settled_at_ms=?,terminal_reason='quota_settlement' " +
      "WHERE reservation_id=? AND provider_id=? AND status='reserved'",
      [now + 12, neuronWinner.reservation_id, neuronProviderId],
    );

    const neuronVerification = rows(await query(
      "SELECT r.status,r.quota_unit,r.actual_units,r.input_units_per_token,r.output_units_per_token," +
        "q.used_units,q.reserved_units,q.used_tokens,q.reserved_tokens," +
        "(SELECT COUNT(*) FROM provider_audit_events a " +
          "WHERE a.event_id='quota-reservation:' || r.reservation_id || ':settled') AS audit_count " +
      "FROM quota_reservations r " +
      "JOIN provider_quota_windows q ON q.provider_id=r.provider_id AND q.window_id=r.window_id " +
      "WHERE r.reservation_id=?",
      [neuronWinner.reservation_id],
    ))[0];
    if (
      !neuronVerification ||
      neuronVerification.status !== "settled" ||
      neuronVerification.quota_unit !== "micro_neurons" ||
      Number(neuronVerification.actual_units) !== 120200 ||
      Number(neuronVerification.input_units_per_token) !== 5500 ||
      Number(neuronVerification.output_units_per_token) !== 36400 ||
      Number(neuronVerification.used_units) !== 120200 ||
      Number(neuronVerification.reserved_units) !== 0 ||
      Number(neuronVerification.used_tokens) !== 5 ||
      Number(neuronVerification.reserved_tokens) !== 0 ||
      Number(neuronVerification.audit_count) !== 1
    ) {
      throw new Error("Micro-Neuron exact settlement and audit assertion failed.");
    }

    // A resource overrun must hold the provider even when raw token usage is below its token estimate.
    const overrunReservation = "probe-neuron-overrun-" + suffix;
    const overrunWindowId = neuronWindowIds[0];
    await query(
      "INSERT INTO quota_reservations (" +
        "reservation_id,provider_id,window_id,estimated_tokens,estimated_units,quota_unit," +
        "input_units_per_token,output_units_per_token,status,created_at_ms,model_id,family_id" +
      ") VALUES (?,?,?,100,30000,'micro_neurons',5500,36400,'reserved',?,?,?)",
      [overrunReservation, neuronProviderId, overrunWindowId, now + 20, neuronModelId, neuronFamilyId],
    );
    await query(
      "UPDATE quota_reservations SET dispatch_started_at_ms=? WHERE reservation_id=? AND status='reserved'",
      [now + 21, overrunReservation],
    );
    await query(
      "UPDATE quota_reservations SET status='settled',actual_tokens=2,actual_units=41900," +
      "input_tokens=1,output_tokens=1,settled_at_ms=?,terminal_reason='quota_settlement' " +
      "WHERE reservation_id=? AND status='reserved'",
      [now + 22, overrunReservation],
    );
    const neuronHold = rows(await query(
      "SELECT dispatch_hold,hold_reason FROM provider_controls WHERE provider_id=?",
      [neuronProviderId],
    ))[0];
    if (!neuronHold || Number(neuronHold.dispatch_hold) !== 1 ||
        neuronHold.hold_reason !== "resource_usage_exceeded_reservation") {
      throw new Error("Micro-Neuron unit overrun did not hold the provider with the resource reason.");
    }

    console.log("PASS: 12 concurrent remote D1 token reservations produced one winner.");
    console.log("PASS: 12 concurrent remote D1 micro-Neuron reservations produced one winner across two windows.");
    console.log("PASS: D1 rejected a wrong Neuron charge, then accepted exact rate-based settlement and audit.");
    console.log("PASS: Neuron overrun held provider even though raw token usage remained within its estimate.");
    console.log("PASS: token unknown outcome retained 100 reserved tokens, held provider, and wrote one audit row.");
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (fixtureStarted) {
      try {
        await cleanupFixture();
        console.log("PASS: synthetic staging rows cleaned up.");
      } catch (cleanupError) {
        if (primaryError) {
          console.error("STAGING D1 CLEANUP ALSO FAILED:", cleanupError.message);
        } else {
          throw cleanupError;
        }
      }
    }
  }
}

main().catch((error) => {
  console.error("STAGING D1 TEST FAILED:", error.message);
  process.exitCode = 1;
});
