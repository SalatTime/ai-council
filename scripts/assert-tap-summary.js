#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SUMMARY_FIELDS = ["tests", "pass", "fail", "cancelled", "skipped", "todo"];

export function parseTapSummary(text) {
  const summary = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^#\s+(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/);
    if (match) summary[match[1]] = Number(match[2]);
  }

  const missing = SUMMARY_FIELDS.filter((field) => summary[field] === undefined);
  if (missing.length > 0) {
    throw new Error(`TAP summary missing field(s): ${missing.join(", ")}`);
  }
  if (summary.tests === 0) {
    throw new Error("TAP summary reports zero tests");
  }
  return summary;
}

export function evaluateTapSummary(summary) {
  const failures = [];
  if (summary.fail > 0) failures.push(`fail=${summary.fail}`);
  if (summary.cancelled > 0) failures.push(`cancelled=${summary.cancelled}`);
  if (summary.skipped > 0) failures.push(`skipped=${summary.skipped}`);
  return { ok: failures.length === 0, failures };
}

function main(argv) {
  const path = argv[2];
  if (!path) {
    console.error("Usage: node scripts/assert-tap-summary.js <tap-output-file>");
    return 2;
  }

  let summary;
  try {
    summary = parseTapSummary(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(`TAP summary gate failed: ${error.message}`);
    return 1;
  }

  const { ok, failures } = evaluateTapSummary(summary);
  console.log(
    `TAP summary: tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} ` +
      `cancelled=${summary.cancelled} skipped=${summary.skipped} todo=${summary.todo}`,
  );
  if (!ok) {
    console.error(`TAP summary gate failed: ${failures.join(", ")}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv);
}
