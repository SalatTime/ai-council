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
  if (config?.mode === "appwrite") return "appwrite";
  if (config?.mode === "demo") return "demo";
  return isAppwriteConfigured(config) ? "appwrite" : "demo";
}

export function assertProductionSafe(config) {
  const problems = [];
  if (config?.flags?.PAYMENT_ENABLED !== false) problems.push("PAYMENT_ENABLED must remain false until billing is approved.");
  if (config?.mode === "demo" && config?.flags?.DEMO_SANDBOX_ENABLED !== true) problems.push("Demo sandbox is disabled but no backend is configured.");
  return { ok: problems.length === 0, problems };
}

export const config = mergeConfig();
