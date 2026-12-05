import { readFile } from "node:fs/promises";
import { validateProviderRegistry } from "../src/provider-registry.js";

const path = new URL("../registry/providers.json", import.meta.url);
let registry;
try {
  registry = JSON.parse(await readFile(path, "utf8"));
} catch (error) {
  console.error("REGISTRY_READ_FAILED:", error.message);
  process.exit(2);
}

const result = validateProviderRegistry(registry);
for (const warning of result.warnings) console.warn("WARNING:", warning);
for (const error of result.errors) console.error("ERROR:", error);

if (!result.valid) {
  console.error("Provider registry rejected. Active providers must be quarantined until corrected.");
  process.exit(1);
}

const active = registry.providers.filter((p) =>
  ["VERIFIED_FREE", "FREE_WITH_RESTRICTIONS", "TRIAL_ONLY"].includes(p.status)
).length;

console.log(
  "Registry valid. Active providers:", active,
  "| Discovery queue:", registry.discoveryQueue.length,
  "| Default:", registry.policy.unknownDefaultsTo,
);
