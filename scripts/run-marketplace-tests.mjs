#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

function hasPglite() {
  try {
    require.resolve("@electric-sql/pglite");
    return true;
  } catch {
    return false;
  }
}

function runNpm(args) {
  const result = spawnSync(npmCommand, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) {
    console.error(`Could not run npm ${args.join(" ")}: ${result.error.message}`);
    return 1;
  }
  return Number.isInteger(result.status) ? result.status : 1;
}

// GitHub CI installs dependencies before calling this runner. Render static
// sites may start the configured build command without node_modules; detect
// that case and install the locked dev dependency needed by PGlite tests.
if (!hasPglite()) {
  console.log("PGlite test dependency is missing; installing package-lock dependencies.");
  const installStatus = runNpm(["ci", "--include=dev"]);
  if (installStatus !== 0) process.exit(installStatus);
  if (!hasPglite()) {
    console.error("@electric-sql/pglite is still unavailable after npm ci.");
    process.exit(1);
  }
}

process.exit(runNpm(["run", "marketplace:test:core"]));
