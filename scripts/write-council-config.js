import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const enabled = process.env.AICOUNCIL_STREAM_ENABLED === "true";
const baseUrl = (process.env.AICOUNCIL_API_BASE_URL || "").trim();

if (enabled) {
  if (!baseUrl) {
    throw new Error("AICOUNCIL_STREAM_ENABLED requires AICOUNCIL_API_BASE_URL.");
  }
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("AICOUNCIL_API_BASE_URL must be a valid absolute URL.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/"
  ) {
    throw new Error("Council API base URL must be an HTTPS origin without credentials, path, query, or fragment.");
  }
}

const config = {
  enabled,
  baseUrl: enabled ? new URL(baseUrl).origin : ""
};
const source = [
  "/* Generated at build time. Runtime endpoint only; never place OIDC tokens here. */",
  "window.AICOUNCIL_API_CONFIG = Object.freeze(" + JSON.stringify(config, null, 2) + ");",
  ""
].join("\n");

await writeFile(resolve("web/council-config.js"), source, "utf8");
process.stdout.write(enabled
  ? "Council API endpoint configuration prepared; authentication is still required at runtime.\n"
  : "Council API endpoint is disabled for this build.\n");
