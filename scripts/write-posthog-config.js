import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const EU_INGESTION_HOST = "https://eu.i.posthog.com";
const enabledRequested = process.env.POSTHOG_TELEMETRY_ENABLED === "true";
const projectToken = (process.env.POSTHOG_PROJECT_TOKEN || "").trim();
const apiHost = (process.env.POSTHOG_API_HOST || EU_INGESTION_HOST).trim();
const buildMode = process.env.POSTHOG_BUILD_MODE === "production" ? "production" : "debug";

if (enabledRequested) {
  if (!/^phc_[A-Za-z0-9]+$/.test(projectToken)) {
    throw new Error("PostHog telemetry was enabled, but POSTHOG_PROJECT_TOKEN is missing or invalid.");
  }
  if (apiHost !== EU_INGESTION_HOST) {
    throw new Error("PostHog telemetry was enabled, but POSTHOG_API_HOST is not the approved EU ingestion host.");
  }
}

const config = {
  enabled: enabledRequested,
  projectToken: enabledRequested ? projectToken : "",
  apiHost: enabledRequested ? EU_INGESTION_HOST : "",
  buildMode,
};

const destination = resolve("web/posthog-config.js");
const source = [
  "/* Generated at build time. Do not commit a live project token. */",
  "window.AICOUNCIL_POSTHOG_CONFIG = Object.freeze(" + JSON.stringify(config, null, 2) + ");",
  "",
].join("\n");

await writeFile(destination, source, { encoding: "utf8" });

if (!enabledRequested) {
  process.stdout.write("PostHog telemetry is disabled for this build.\n");
} else {
  process.stdout.write("PostHog EU telemetry configuration prepared.\n");
}
