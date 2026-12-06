import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTapSummary, evaluateTapSummary } from "../scripts/assert-tap-summary.js";

const SCRIPT = fileURLToPath(new URL("../scripts/assert-tap-summary.js", import.meta.url));

function summary(overrides = {}) {
  return { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0, ...overrides };
}

function runGate(contents) {
  const dir = mkdtempSync(join(tmpdir(), "tap-summary-"));
  try {
    const path = join(dir, "tap.txt");
    writeFileSync(path, contents);
    return spawnSync(process.execPath, [SCRIPT, path], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("parses TAP summary counts", () => {
  const parsed = parseTapSummary(
    "ok 1 - example\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1.2\n",
  );
  assert.deepEqual(parsed, { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
});

test("tolerates whitespace and uses the final summary block", () => {
  const parsed = parseTapSummary(
    [
      "# tests 1",
      "# pass 1",
      "# fail 0",
      "# cancelled 0",
      "# skipped 0",
      "# todo 0",
      "#   tests   3  ",
      "#   pass   1  ",
      "#   fail   1  ",
      "#   cancelled   1  ",
      "#   skipped   0  ",
      "#   todo   0  ",
      "    # tests 99",
      "    # pass 99",
      "    # fail 99",
      "    # cancelled 99",
      "    # skipped 99",
      "    # todo 99",
    ].join("\r\n"),
  );
  assert.equal(parsed.tests, 3);
  assert.equal(parsed.fail, 1);
  assert.equal(parsed.cancelled, 1);
});

test("rejects missing and incomplete TAP summaries", () => {
  assert.throws(() => parseTapSummary("ok 1 - example\n1..1\n"), /missing field/);
  assert.throws(() => parseTapSummary("# tests 1\n# pass 1\n# fail 0\n"), /cancelled, skipped, todo/);
  assert.throws(
    () => parseTapSummary("# tests 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n"),
    /zero tests/,
  );
});

test("gate passes only when fail, cancelled, and skipped are zero", () => {
  assert.deepEqual(evaluateTapSummary(summary()), { ok: true, failures: [] });
  assert.deepEqual(evaluateTapSummary(summary({ fail: 1 })).failures, ["fail=1"]);
  assert.deepEqual(evaluateTapSummary(summary({ cancelled: 1 })).failures, ["cancelled=1"]);
  assert.deepEqual(evaluateTapSummary(summary({ skipped: 1 })).failures, ["skipped=1"]);
  assert.equal(evaluateTapSummary(summary({ fail: 1, cancelled: 1, skipped: 1 })).ok, false);
});

test("CLI exits zero for a clean summary", () => {
  const result = runGate("# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /tests=2 pass=2 fail=0 cancelled=0 skipped=0 todo=0/);
});

test("CLI exits nonzero for cancelled or skipped tests and missing summaries", () => {
  const cancelled = runGate("# tests 2\n# pass 2\n# fail 0\n# cancelled 1\n# skipped 0\n# todo 0\n");
  assert.equal(cancelled.status, 1);
  assert.match(cancelled.stderr, /cancelled=1/);

  const skipped = runGate("# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n");
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /skipped=1/);

  const missing = runGate("ok 1 - example\n");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing field/);
});
