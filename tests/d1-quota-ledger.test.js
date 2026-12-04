import test from "node:test";
import assert from "node:assert/strict";
import { D1QuotaLedger } from "../src/d1-quota-ledger.js";

const NOW = Date.parse("2026-12-04T21:00:00.000Z");

class FakeStatement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async run() {
    this.db.last = { sql: this.sql, values: this.values };
    return { success: true, meta: { changes: this.db.changes ?? 1 } };
  }
}
class FakeD1 {
  prepare(sql) { return new FakeStatement(this, sql); }
}

test("reservation stores model and family identity", async () => {
  const db = new FakeD1();
  const ledger = new D1QuotaLedger(db);
  const result = await ledger.reserve({
    providerId: "provider-1", windowId: "day-1", reservationId: "reservation-1",
    estimatedTokens: 612, modelId: "vendor/model-1", familyId: "vendor-family", now: NOW,
  });
  assert.equal(result.ok, true);
  assert.match(db.last.sql, /model_id, family_id/);
  assert.deepEqual(db.last.values, [
    "reservation-1", "provider-1", "day-1", 612, NOW, "vendor/model-1", "vendor-family",
  ]);
});

test("reservation rejects missing model identity before D1 write", async () => {
  const db = new FakeD1();
  const ledger = new D1QuotaLedger(db);
  await assert.rejects(ledger.reserve({
    providerId: "provider-1", windowId: "day-1", reservationId: "reservation-1",
    estimatedTokens: 612, modelId: "", familyId: "vendor-family", now: NOW,
  }), /Invalid quota reservation input/);
  assert.equal(db.last, undefined);
});

test("pending reservation race returns a safe denial", async () => {
  const db = new FakeD1();
  db.prepare = () => ({
    bind() { return this; },
    async run() { throw new Error("QUOTA_RESERVATION_PENDING_RECONCILIATION"); },
  });
  const ledger = new D1QuotaLedger(db);
  const result = await ledger.reserve({
    providerId: "provider-1", windowId: "day-1", reservationId: "reservation-2",
    estimatedTokens: 100, modelId: "vendor/model-1", familyId: "vendor-family", now: NOW,
  });
  assert.deepEqual(result, {
    ok: false, reason: "QUOTA_RESERVATION_PENDING_RECONCILIATION",
  });
});

test("settlement stores exact input/output usage and the total", async () => {
  const db = new FakeD1();
  const ledger = new D1QuotaLedger(db);
  await ledger.settle("reservation-1", { inputTokens: 40, outputTokens: 60 }, NOW);
  assert.match(db.last.sql, /input_tokens = \?, output_tokens = \?/);
  assert.deepEqual(db.last.values, [100, 40, 60, NOW, "reservation-1"]);
});

test("settlement rejects invalid usage before D1 write", async () => {
  const db = new FakeD1();
  const ledger = new D1QuotaLedger(db);
  await assert.rejects(
    ledger.settle("reservation-1", { inputTokens: 1.5, outputTokens: 1 }, NOW),
    /Invalid quota settlement input/,
  );
  await assert.rejects(
    ledger.settle("reservation-1", { inputTokens: -1, outputTokens: 2 }, NOW),
    /Invalid quota settlement input/,
  );
  assert.equal(db.last, undefined);
});

test("unknown outcome stores a constrained terminal reason", async () => {
  const db = new FakeD1();
  const ledger = new D1QuotaLedger(db);
  await ledger.markUnknown("reservation-1", "provider-1", "quota_settlement_failed", NOW);
  assert.match(db.last.sql, /terminal_reason = \?/);
  assert.deepEqual(db.last.values, [
    "quota_settlement_failed", NOW, "reservation-1", "provider-1",
  ]);
  await assert.rejects(
    ledger.markUnknown("reservation-1", "provider-1", "invented_reason", NOW),
    /Invalid unknown-outcome input/,
  );
});

test("settlement and release require exactly one changed row", async () => {
  const db = new FakeD1();
  db.changes = 0;
  const ledger = new D1QuotaLedger(db);
  await assert.rejects(
    ledger.settle("reservation-1", { inputTokens: 1, outputTokens: 2 }, NOW),
    /QUOTA_SETTLEMENT_NOT_APPLIED/,
  );
  await assert.rejects(
    ledger.releaseNotSent("reservation-1", NOW),
    /QUOTA_RESERVATION_RELEASE_NOT_APPLIED/,
  );
});
