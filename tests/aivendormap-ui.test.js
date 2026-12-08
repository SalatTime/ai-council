import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../web/aivendormap/index.html", import.meta.url), "utf8");
const landing = await readFile(new URL("../web/aivendormap/home.html", import.meta.url), "utf8");
const css = await readFile(new URL("../web/aivendormap.css", import.meta.url), "utf8");
const ui = await readFile(new URL("../web/aivendormap.js", import.meta.url), "utf8");
const core = await readFile(new URL("../src/aivendormap-core.js", import.meta.url), "utf8");
const publicCore = await readFile(new URL("../web/aivendormap-core.js", import.meta.url), "utf8");
const rootLanding = await readFile(new URL("../web/index.html", import.meta.url), "utf8");

test("AIVendorMap demo route references the real CSS and module", () => {
  assert.match(html, /href="\.\.\/aivendormap\.css"/);
  assert.match(html, /src="\.\.\/aivendormap\.js"/);
  assert.ok(css.length > 1000);
  assert.ok(ui.includes("./aivendormap-core.js"));
  assert.ok(core.includes("evaluateRequest"));
  assert.equal(publicCore, core, "published review engine must match tested source");
  assert.match(html, /src="\.\.\/aivendormap\.js"/);
  assert.match(rootLanding, /AIVendorMap — Approve AI at work/);
  assert.match(rootLanding, /href="\.\/aivendormap\/index\.html"/);
});

test("demo mode is explicit and does not pretend to persist cloud data", () => {
  assert.match(html, /Guided demo/);
  assert.match(ui, /Nothing is sent or saved/i);
  assert.equal((ui.match(/data-open=/g) || []).length, 1);
  assert.match(ui, /help-button/);
  assert.doesNotMatch(ui, /localStorage|sessionStorage/);
  assert.doesNotMatch(ui, /fetch\(/);
});

test("navigation includes the main governance workflows", () => {
  for (const page of ["overview","requests","catalogue","reviews","policy","audit","pricing"]) {
    assert.match(html, new RegExp('data-page="' + page + '"'));
    assert.ok(ui.includes('page==="'+page+'"') || ui.includes('page === "'+page+'"') || page === "overview");
  }
});

test("Arabic language and RTL shell are present", () => {
  assert.match(html, /value="ar"/);
  assert.match(ui, /language==="ar"\?"ar"/);
  assert.match(css, /\.rtl \.app/);
});

test("payment processing is not included in the client app", () => {
  assert.doesNotMatch(ui, /stripe|paddle|payment.?intent|createPayment/i);
  assert.match(ui, /Checkout, payment processing and subscriptions are disabled/);
});

test("marketing landing page is available and links to the interactive workspace", () => {
  assert.match(landing, /Approve AI at work/);
  assert.match(landing, /href="\.\/index\.html"/);
  assert.match(landing, /PROPOSED PRICING/i);
  assert.match(landing, /does not certify compliance/i);
});
