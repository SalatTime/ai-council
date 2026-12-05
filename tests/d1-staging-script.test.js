import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const script = await readFile(
  new URL("../scripts/run-d1-staging-concurrency.js", import.meta.url),
  "utf8",
);

test("remote D1 script refuses every database except the exact staging name", () => {
  assert.match(script, /const DATABASE_NAME = "ai-council-staging"/);
  assert.match(script, /metadata\.name !== DATABASE_NAME/);
  assert.ok(script.indexOf("metadata.name !== DATABASE_NAME") < script.indexOf("fixtureStarted = true"));
  assert.match(script, /No test rows were created/);
});

test("remote D1 script requires the schema for migration 0009 resource units", () => {
  assert.match(script, /migrations 0001-0009/);
  for (const column of [
    "quota_unit",
    "estimated_units",
    "actual_units",
    "input_units_per_token",
    "output_units_per_token",
  ]) assert.ok(script.includes(column), "Missing checked column " + column);
  assert.match(script, /quota_reservations_validate_unit_settlement/);
  assert.match(script, /quota_reservations_after_unit_overrun/);
});

test("remote D1 script tests both token and micro-Neuron concurrency across windows", () => {
  assert.match(script, /Promise\.allSettled\(reservationIds\.map/);
  assert.match(script, /Promise\.allSettled\(neuronReservationIds\.map/);
  assert.ok(script.includes("quota_unit") && script.includes("micro_neurons"));
  assert.match(script, /neuronWindowIds\[index % neuronWindowIds\.length\]/);
  assert.match(script, /insertedCount !== 1/);
  assert.match(script, /neuronInserted !== 1/);
});

test("remote D1 script requires exact Neuron pricing and rejects bad settlement", () => {
  assert.match(script, /input_units_per_token.*output_units_per_token/);
  assert.match(script, /5500,36400/);
  assert.match(script, /actual_units=120199/);
  assert.match(script, /RESOURCE_UNIT_ACTUAL_USAGE_MISMATCH/);
  assert.match(script, /actual_units=120200/);
  assert.match(script, /resource_usage_exceeded_reservation/);
});

test("remote D1 cleanup is scoped to the two generated synthetic provider ids", () => {
  assert.match(script, /const providerId = "staging-probe-" \+ suffix/);
  assert.match(script, /const neuronProviderId = "staging-neuron-probe-" \+ suffix/);
  assert.match(script, /DELETE FROM quota_reservations WHERE provider_id=\?/);
  assert.match(script, /DELETE FROM provider_controls WHERE provider_id=\?/);
  assert.doesNotMatch(script, /\bDROP\s+(?:TABLE|DATABASE)\b/i);
  assert.doesNotMatch(script, /DELETE\s+FROM\s+(?:quota_reservations|provider_controls)\s*;/i);
  assert.match(script, /Promise\.allSettled/);
});
