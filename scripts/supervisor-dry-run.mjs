import { readFile } from "node:fs/promises";
import { planSupervisorDryRun } from "../src/supervisor-dry-run.js";

function usage() {
  return "Usage: node scripts/supervisor-dry-run.mjs <snapshot.json>";
}

const args = process.argv.slice(2);
if (args.length !== 1 || args[0].trim() === "") {
  console.error(usage());
  process.exitCode = 2;
} else {
  try {
    const raw = await readFile(args[0], "utf8");
    const snapshot = JSON.parse(raw);
    const result = planSupervisorDryRun(snapshot);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    const code = error instanceof SyntaxError
      ? "INVALID_SNAPSHOT_JSON"
      : error instanceof TypeError
        ? "INVALID_SNAPSHOT"
        : "SNAPSHOT_READ_FAILED";
    console.error(code + ": " + error.message);
    process.exitCode = 1;
  }
}
