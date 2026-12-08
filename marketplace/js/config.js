import "../runtime-config.js";
/**
 * Client configuration. Values are intentionally blank/placeholder: no
 * credentials, API keys or project secrets belong in a static site.
 *
 * Set these values from the deployment environment when the Appwrite project
 * and free-tier quotas have been verified. Until then the UI runs in a clearly
 * labelled local sandbox and never claims that data is persisted remotely.
 */
import { PRODUCT } from "./schemas.js";

export const COLLECTIONS = Object.freeze({
  profiles: "mb_profiles",
  providers: "mb_providers",
  providerDirectory: "mb_provider_directory",
  buyerRequests: "mb_buyer_requests",
  requestContacts: "mb_request_contacts",
  matches: "mb_matches",
  providerOpportunities: "mb_provider_opportunities",
  introRequests: "mb_intro_requests",
  introShares: "mb_intro_shares",
  memberships: "mb_memberships",
  abuseReports: "mb_abuse_reports",
  contactMessages: "mb_contact_messages",
  auditLog: "mb_audit_log",
  rateLimits: "mb_rate_limits",
});

export const DEFAULT_CONFIG = Object.freeze({
  productName: PRODUCT.name,
  siteUrl: PRODUCT.siteUrl,
  supportEmail: PRODUCT.supportEmail,
  mode: "auto",
  neon: {
    // Public values only. The browser never receives a database connection
    // string, a database password, a service key or a Neon API key.
    authUrl: "",
    dataApiUrl: "",
    providerDirectoryPageSize: 100,
  },
  appwrite: {
    endpoint: "",
    projectId: "",
    databaseId: "matchbrief",
    collections: COLLECTIONS,
    functions: { api: "matchbrief-api" },
  },
  flags: {
    PAYMENT_ENABLED: false,
    CONTACT_UNLOCK_ENABLED: false,
    MATCH_FUNCTION_ENABLED: false,
    PROVIDER_DISTRIBUTION_ENABLED: false,
    ADMIN_FUNCTION_ENABLED: false,
    DEMO_SANDBOX_ENABLED: true,
  },
  limits: {
    buyerRequestsPerHour: 5,
    introRequestsPerDay: 10,
    abuseReportsPerHour: 3,
    contactMessagesPerHour: 3,
  },
});

export function mergeConfig(overrides = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    neon: { ...DEFAULT_CONFIG.neon, ...(overrides.neon || {}) },
    appwrite: {
      ...DEFAULT_CONFIG.appwrite,
      ...(overrides.appwrite || {}),
      collections: { ...COLLECTIONS, ...(overrides.appwrite?.collections || {}) },
      functions: { ...DEFAULT_CONFIG.appwrite.functions, ...(overrides.appwrite?.functions || {}) },
    },
    flags: { ...DEFAULT_CONFIG.flags, ...(overrides.flags || {}) },
    limits: { ...DEFAULT_CONFIG.limits, ...(overrides.limits || {}) },
  };
}

/**
 * Static sites cannot read process environment variables at runtime. A
 * deployment may inject a small, public-only object before the modules load:
 *   window.MATCHBRIEF_CONFIG = { mode: "neon", neon: { authUrl, dataApiUrl } }
 * Nothing secret may be placed there.
 */
export function readRuntimeConfig(globalObject = globalThis) {
  const injected = globalObject?.MATCHBRIEF_CONFIG;
  return injected && typeof injected === "object" && !Array.isArray(injected) ? injected : {};
}

function isHttpsUrl(value) {
  return /^https:\/\/[^\s]+$/i.test(String(value || "").trim());
}

export function isNeonConfigured(config) {
  const neon = config?.neon;
  if (!neon) return false;
  return isHttpsUrl(neon.authUrl) && isHttpsUrl(neon.dataApiUrl);
}

export function hasNeonIntent(config) {
  if (config?.mode === "neon") return true;
  return Boolean(String(config?.neon?.authUrl || "").trim() || String(config?.neon?.dataApiUrl || "").trim());
}

export function isAppwriteConfigured(config) {
  const appwrite = config?.appwrite;
  if (!appwrite) return false;
  const endpoint = String(appwrite.endpoint || "");
  const projectId = String(appwrite.projectId || "");
  const databaseId = String(appwrite.databaseId || "");
  return (
    /^https:\/\/[^\s]+$/i.test(endpoint) &&
    projectId.length >= 5 &&
    !/placeholder|your-|changeme/i.test(projectId) &&
    databaseId.length >= 3
  );
}

export function resolveMode(config) {
  if (config?.mode === "demo") return "demo";
  if (config?.mode === "neon") return "neon";
  if (config?.mode === "appwrite") return "appwrite";
  if (hasNeonIntent(config)) return "neon";
  return isAppwriteConfigured(config) ? "appwrite" : "demo";
}

export function assertProductionSafe(config) {
  const problems = [];
  if (config?.flags?.PAYMENT_ENABLED !== false) problems.push("PAYMENT_ENABLED must remain false until billing is approved.");
  const mode = resolveMode(config);
  if (mode === "demo" && config?.flags?.DEMO_SANDBOX_ENABLED !== true) problems.push("Demo sandbox is disabled but no backend is configured.");
  if (mode === "neon" && !isNeonConfigured(config)) {
    problems.push("Neon is selected but NEON_AUTH_URL and NEON_DATA_API_URL are not both valid https URLs. The app must fail closed, not fall back to demo data.");
  }
  return { ok: problems.length === 0, problems };
}

export const config = mergeConfig(readRuntimeConfig());
