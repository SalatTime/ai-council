import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const enabled = process.env.AUTH0_ENABLED === "true";
const clientId = (process.env.AUTH0_CLIENT_ID || "").trim();
const domain = (process.env.AUTH0_DOMAIN || "").trim().toLowerCase();
const audience = (process.env.AUTH0_AUDIENCE || "").trim();

const DEFAULT_DOMAIN = "auth0-disabled.invalid";
const REQUIRED_AUDIENCE = "https://ai-council-api.example";

if (enabled) {
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(clientId)) {
    throw new Error("Auth0 is enabled but AUTH0_CLIENT_ID is missing or invalid.");
  }
  if (
    !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.auth0\.com$/.test(domain) ||
    domain.includes("..")
  ) {
    throw new Error("Auth0 is enabled but AUTH0_DOMAIN must be the default Auth0 tenant host (*.auth0.com); custom domains are not accepted here.");
  }
  if (audience !== REQUIRED_AUDIENCE) {
    throw new Error("Auth0 is enabled but AUTH0_AUDIENCE must exactly match the AI Council API identifier.");
  }
}

const effective = enabled
  ? { enabled: true, clientId, domain, audience }
  : { enabled: false, clientId: "", domain: DEFAULT_DOMAIN, audience: "" };

function xml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const webConfig = [
  "/* Generated at build time. Auth0 values are public Native-app identifiers, never secrets. */",
  "window.AICOUNCIL_AUTH_CONFIG = Object.freeze(" + JSON.stringify({ enabled: effective.enabled }) + ");",
  ""
].join("\n");

const androidResources = [
  "<?xml version=\"1.0\" encoding=\"utf-8\"?>",
  "<resources>",
  "    <string name=\"auth0_client_id\">" + xml(effective.clientId) + "</string>",
  "    <string name=\"auth0_domain\">" + xml(effective.domain) + "</string>",
  "    <string name=\"auth0_audience\">" + xml(effective.audience) + "</string>",
  "</resources>",
  ""
].join("\n");

const webPath = resolve("web/auth-config.js");
const androidPath = resolve("android/app/src/main/res/values/auth0.xml");
await mkdir(dirname(androidPath), { recursive: true });
await writeFile(webPath, webConfig, "utf8");
await writeFile(androidPath, androidResources, "utf8");

process.stdout.write(enabled
  ? "Auth0 Native configuration generated; no client secret or refresh-token scope is used.\n"
  : "Auth0 Native is disabled for this build; tenant and client identifiers remain blank.\n");
