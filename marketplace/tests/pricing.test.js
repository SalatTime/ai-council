import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PLANS, PLAN_POLICY } from "../js/schemas.js";

const pricingUrl = new URL("../pricing.html", import.meta.url);

test("paid plans never buy matching priority", async () => {
  const html = await readFile(pricingUrl, "utf8");
  assert.doesNotMatch(html, /tie-?break/i);
  assert.doesNotMatch(html, /priority placement/i);
  assert.match(html, /Paid plans never buy priority/);
  for (const plan of PLANS) {
    for (const feature of plan.features) {
      assert.doesNotMatch(feature, /priority placement|tie-?break/i, `${plan.id}: ${feature}`);
    }
  }
  assert.match(PLAN_POLICY, /never change matching order/i);
  assert.match(PLAN_POLICY, /buyer's explicit approval/i);
});

test("pricing keeps official competitor benchmarks and no checkout flow", async () => {
  const html = await readFile(pricingUrl, "utf8");
  assert.match(html, /https:\/\/www\.sortlist\.fr\/providers\/pricing/);
  assert.match(html, /€129/);
  assert.match(html, /20 credits/);
  assert.match(html, /https:\/\/clutch\.co\/get-listed/);
  assert.match(html, /\$499/);
  assert.match(html, /12-month initial commitment/);
  assert.doesNotMatch(html, /<form[^>]+checkout/i);
  assert.doesNotMatch(html, /stripe|paddle|paypal/i);
  assert.match(html, /Billing is disabled/);
});
