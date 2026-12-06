import test from "node:test";
import assert from "node:assert/strict";
import { D1QuotaLedger } from "../src/d1-quota-ledger.js";
const NOW = Date.parse("2026-12-04T21:00:00.000Z");
class FakeStatement {
  constructor(db,sql){this.db=db;this.sql=sql;this.values=[];}
  bind(...values){this.values=values;return this;}
  async run(){this.db.last={sql:this.sql,values:this.values};this.db.runs.push(this.db.last);return {success:true,meta:{changes:this.db.changes??1}};}
}
class FakeD1 { constructor(){this.runs=[];this.changes=1;} prepare(sql){return new FakeStatement(this,sql);} }

test("reservation stores model and family identity",async()=>{
  const db=new FakeD1(),ledger=new D1QuotaLedger(db);
  const result=await ledger.reserve({providerId:"provider-1",windowId:"day-1",reservationId:"reservation-1",estimatedTokens:612,modelId:"vendor/model-1",familyId:"vendor-family",now:NOW});
  assert.equal(result.ok,true);assert.match(db.last.sql,/model_id, family_id/);
  assert.deepEqual(db.last.values,["reservation-1","provider-1","day-1",612,NOW,"vendor/model-1","vendor-family","tokens",612,1,1]);
});
test("reservation rejects missing model identity before D1 write",async()=>{
  const db=new FakeD1(),ledger=new D1QuotaLedger(db);
  await assert.rejects(ledger.reserve({providerId:"provider-1",windowId:"day-1",reservationId:"reservation-1",estimatedTokens:612,modelId:"",familyId:"vendor-family",now:NOW}),/Invalid quota reservation input/);
  assert.equal(db.last,undefined);
});
test("pending reservation race returns a safe denial",async()=>{
  const db=new FakeD1();db.prepare=()=>({bind(){return this;},async run(){throw new Error("QUOTA_RESERVATION_PENDING_RECONCILIATION");}});
  const result=await new D1QuotaLedger(db).reserve({providerId:"p",windowId:"w",reservationId:"r",estimatedTokens:10,modelId:"m",familyId:"f",now:NOW});
  assert.deepEqual(result,{ok:false,reason:"QUOTA_RESERVATION_PENDING_RECONCILIATION"});
});
test("dispatch marker is persisted before adapter invocation",async()=>{
  const db=new FakeD1();await new D1QuotaLedger(db).markDispatchStarted("r",NOW);
  assert.match(db.last.sql,/dispatch_started_at_ms IS NULL/);assert.deepEqual(db.last.values,[NOW,"r"]);
});
test("settlement persists exact input/output usage and requires dispatch marker",async()=>{
  const db=new FakeD1();await new D1QuotaLedger(db).settle("r",{inputTokens:40,outputTokens:60},NOW);
  assert.match(db.last.sql,/dispatch_started_at_ms IS NOT NULL/);assert.deepEqual(db.last.values,[100,100,40,60,NOW,"r"]);
});
test("settlement rejects invalid usage before D1 write",async()=>{
  const db=new FakeD1(),ledger=new D1QuotaLedger(db);
  await assert.rejects(ledger.settle("r",{inputTokens:1.5,outputTokens:1},NOW),/Invalid quota settlement input/);
  await assert.rejects(ledger.settle("r",{inputTokens:-1,outputTokens:2},NOW),/Invalid quota settlement input/);
  assert.equal(db.last,undefined);
});
test("confirmed not-sent release is limited to reservations without a dispatch marker",async()=>{
  const db=new FakeD1();await new D1QuotaLedger(db).releaseNotSent("r",NOW,"adapter_confirmed_not_sent");
  assert.match(db.last.sql,/dispatch_started_at_ms IS NULL/);
  assert.deepEqual(db.last.values,["adapter_confirmed_not_sent",NOW,"r"]);
});
test("unknown outcome stores constrained reason and requires dispatch marker",async()=>{
  const db=new FakeD1();await new D1QuotaLedger(db).markUnknown("r","p","dispatch_timeout_unknown",NOW);
  assert.match(db.last.sql,/dispatch_started_at_ms IS NOT NULL/);assert.deepEqual(db.last.values,["dispatch_timeout_unknown",NOW,"r","p"]);
});
test("scheduled reconciliation separates undispatched from possibly dispatched reservations",async()=>{
  const db=new FakeD1();const result=await new D1QuotaLedger(db).reconcileStaleReservations({now:NOW,batchSize:25});
  assert.deepEqual(result,{releasedBeforeDispatch:1,markedUnknownAfterDispatch:1});assert.equal(db.runs.length,2);
  assert.match(db.runs[0].sql,/dispatch_started_at_ms IS NULL/);assert.deepEqual(db.runs[0].values,[NOW,NOW-120000,25]);
  assert.match(db.runs[1].sql,/dispatch_started_at_ms IS NOT NULL/);assert.deepEqual(db.runs[1].values,[NOW,NOW-1800000,25]);
});
test("reconciliation validates timestamps and bounds batch size",async()=>{
  const db=new FakeD1(),ledger=new D1QuotaLedger(db);
  await assert.rejects(ledger.reconcileStaleReservations({now:NOW,batchSize:101}),/Invalid reservation reconciliation input/);
  await assert.rejects(ledger.reconcileStaleReservations({now:"later"}),/Invalid reservation reconciliation input/);
  assert.equal(db.runs.length,0);
});
test("settlement and release require exactly one changed reservation",async()=>{
  const db=new FakeD1();db.changes=0;const ledger=new D1QuotaLedger(db);
  await assert.rejects(ledger.settle("r",{inputTokens:1,outputTokens:2},NOW),/QUOTA_SETTLEMENT_NOT_APPLIED/);
  await assert.rejects(ledger.releaseNotSent("r",NOW),/QUOTA_RESERVATION_RELEASE_NOT_APPLIED/);
});

test("micro-neuron reservation stores a distinct unit and integer estimate", async () => {
  const db = new FakeD1();
  const result = await new D1QuotaLedger(db).reserve({
    providerId: "cloudflare-account",
    windowId: "2026-12-05",
    reservationId: "neuron-reservation-1",
    estimatedTokens: 700,
    estimatedUnits: 30_000_000,
    quotaUnit: "micro_neurons",
    inputUnitsPerToken: 5500,
    outputUnitsPerToken: 36400,
    modelId: "@cf/zai-org/glm-4.7-flash",
    familyId: "zai",
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.match(db.last.sql, /quota_unit, estimated_units/);
  assert.deepEqual(db.last.values, [
    "neuron-reservation-1", "cloudflare-account", "2026-12-05",
    700, NOW, "@cf/zai-org/glm-4.7-flash", "zai", "micro_neurons", 30_000_000,
    5500, 36400,
  ]);
});

test("micro-neuron settlement requires the caller to provide resource units explicitly", async () => {
  const db = new FakeD1();
  await assert.rejects(
    new D1QuotaLedger(db).settle(
      "neuron-reservation-1",
      { inputTokens: 2, outputTokens: 3 },
      NOW,
      { quotaUnit: "micro_neurons" },
    ),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Invalid quota settlement input/);
      return true;
    },
  );
  assert.equal(db.runs.length, 0);
});

test("micro-neuron settlement stores actual resource units separately from raw tokens", async () => {
  const db = new FakeD1();
  await new D1QuotaLedger(db).settle(
    "neuron-reservation-1",
    { inputTokens: 2, outputTokens: 3 },
    NOW,
    { actualUnits: 120_200, quotaUnit: "micro_neurons" },
  );
  assert.match(db.last.sql, /actual_tokens=\?, actual_units=\?/);
  assert.deepEqual(db.last.values, [5, 120_200, 2, 3, NOW, "neuron-reservation-1"]);
});

test("resource quota reservation rejects mixed units and unsafe integer estimates", async () => {
  const db = new FakeD1();
  const ledger = new D1QuotaLedger(db);
  await assert.rejects(ledger.reserve({
    providerId: "p", windowId: "w", reservationId: "r",
    estimatedTokens: 10, estimatedUnits: 9, quotaUnit: "tokens",
    modelId: "m", familyId: "f", now: NOW,
  }), /Invalid quota reservation input/);
  await assert.rejects(ledger.reserve({
    providerId: "p", windowId: "w", reservationId: "r",
    estimatedTokens: 10, estimatedUnits: Number.MAX_SAFE_INTEGER + 1,
    quotaUnit: "micro_neurons", modelId: "m", familyId: "f", now: NOW,
  }), /Invalid quota reservation input/);
  assert.equal(db.runs.length, 0);
});

test("settlement rejects non-integer resource usage", async () => {
  const db = new FakeD1();
  await assert.rejects(
    new D1QuotaLedger(db).settle("r", { inputTokens: 1, outputTokens: 2 }, NOW, {
      actualUnits: 1.5,
    }),
    /Invalid quota settlement input/,
  );
  assert.equal(db.runs.length, 0);
});
