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
 * Requires all migrations 0001-0008 to be applied to the staging DB.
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
    "'quota_reservations_validate_update')",
  );
  const found = new Set(rows(triggerResult).map((row) => row.name));
  for (const expected of [
    "quota_reservations_no_parallel_pending",
    "quota_reservations_after_unknown",
    "quota_reservations_after_unknown_audit",
    "quota_reservations_validate_update",
  ]) {
    if (!found.has(expected)) {
      throw new Error("Required migration trigger is missing: " + expected);
    }
  }

  const columnsResult = await query("SELECT name FROM pragma_table_info('quota_reservations')");
  const columns = new Set(rows(columnsResult).map((row) => row.name));
  for (const expected of ["model_id", "family_id", "dispatch_started_at_ms", "terminal_reason"]) {
    if (!columns.has(expected)) {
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
}

async function cleanupFixture() {
  // Keep the dependency order, but attempt every cleanup even if one fails.
  // This avoids abandoning later synthetic rows after a partial cleanup error.
  const statements = [
    ["DELETE FROM quota_reservations WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_audit_events WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_models WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_quota_windows WHERE provider_id=?", [providerId]],
    ["DELETE FROM provider_controls WHERE provider_id=?", [providerId]],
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

    console.log("PASS: 12 concurrent remote D1 reservations produced exactly one winner.");
    console.log("PASS: pending reservations blocked across both quota windows.");
    console.log("PASS: unknown outcome retained 100 reserved tokens, held the provider, and wrote one audit row.");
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
