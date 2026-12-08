import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ui = await readFile(new URL("../web/local-engine-ui.js", import.meta.url), "utf8");
const engine = await readFile(new URL("../web/local-engine.js", import.meta.url), "utf8");
const stylesheet = await readFile(new URL("../web/local-engine.css", import.meta.url), "utf8");
const worker = await readFile(new URL("../web/service-worker.js", import.meta.url), "utf8");
const manifest = await readFile(new URL("../web/manifest.webmanifest", import.meta.url), "utf8");
const deployment = await readFile(new URL("../vercel.json", import.meta.url), "utf8");
const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const netlify = await readFile(new URL("../netlify.toml", import.meta.url), "utf8");

test("the browser performs no model request until the user explicitly tests the local connection", () => {
  assert.match(ui, /connectButton\.addEventListener\("click", async \(\) => \{/);
  assert.match(ui, /navigator\.permissions\?\.query/);
  assert.match(ui, /permissionState === "denied"/);
  assert.match(ui, /endpointInput\.addEventListener\("input"/);
  assert.match(ui, /candidate\.listModels\(\)/);
  assert.match(ui, /window\.aiCouncilLocalEngine =/);
  assert.match(ui, /local-stage-model-grid/);
  assert.match(ui, /data-stage-model/);
  assert.match(ui, /models: selectedModels\(\)/);
  assert.match(ui, /selectedModels\(\)/);
  assert.doesNotMatch(ui, /new LocalModelClient\([^\n]*\)\.listModels\(/);
});

test("CSP permits validated local endpoints while keeping scripts and content self-hosted", () => {
  assert.match(html, /connect-src 'self' https:\/\/\*\.workers\.dev http: https:/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /object-src 'none'/);
  assert.match(engine, /isAllowedLocalHost/);
});

test("the local runtime never embeds an API key or Authorization header", () => {
  assert.match(engine, /credentials:\s*"omit"/);
  assert.match(engine, /targetAddressSpace:\s*this\.addressSpace/);
  assert.doesNotMatch(engine, /authorization\s*:/i);
  assert.doesNotMatch(ui, /api[_-]?key|bearer\s+/i);
});

test("the interface discloses that the four roles use one local model and files are not analyzed", () => {
  assert.match(ui, /النموذج نفسه بالتتابع/);
  assert.match(ui, /لم تُقرأ الملفات المختارة/);
  assert.match(ui, /لا يوجد بحث ويب أو مزوّد سحابي/);
});

test("the local engine UI remains responsive and keyboard accessible", () => {
  assert.match(stylesheet, /@media \(max-width: 760px\)/);
  assert.match(stylesheet, /@media \(max-width: 420px\)/);
  assert.match(stylesheet, /:focus-visible/);
  assert.match(stylesheet, /local-engine-connect-row/);
});

test("the PWA caches only same-origin GET app-shell assets and leaves model requests uncached", () => {
  assert.match(manifest, /"display": "standalone"/);
  assert.match(worker, /request\.method !== "GET"/);
  assert.match(worker, /url\.origin !== self\.location\.origin/);
  assert.match(worker, /APP_SHELL/);
  assert.match(ui, /serviceWorker\.register/);
});

test("Vercel and Netlify configurations publish only static files without server functions", () => {
  const config = JSON.parse(deployment);
  assert.equal(config.outputDirectory, "web");
  assert.equal(config.functions, undefined);
  assert.equal(config.buildCommand, undefined);
  assert.match(netlify, /publish = "web"/);
  assert.match(netlify, /local-network=\(self\), loopback-network=\(self\)/);
});
