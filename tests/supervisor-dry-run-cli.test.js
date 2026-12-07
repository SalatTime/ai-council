import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = resolve(repositoryRoot, "scripts/supervisor-dry-run.mjs");
const fixturePath = resolve(repositoryRoot, "fixtures/supervisor-dry-run.json");

function runCli(args) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
    timeout: 5_000,
  });
}

test("dry-run CLI prints a JSON plan and performs no external calls", () => {
  const result = runCli([fixturePath]);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mode, "DRY_RUN");
  assert.equal(output.noExternalCalls, true);
  assert.ok(output.actions.length >= 2);
  assert.ok(output.blocked.some((item) => item.reason === "QUOTA_EXHAUSTED"));
  assert.ok(output.blocked.some((item) =>
    item.reason === "DISPATCH_RECONCILIATION_REQUIRED"
  ));
});

test("dry-run CLI requires exactly one explicit snapshot path", () => {
  const result = runCli([]);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});

test("dry-run CLI rejects more than one snapshot path", () => {
  const result = runCli([fixturePath, fixturePath]);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});
