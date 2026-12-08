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

/**
 * Public browser configuration must never carry a credential. The Data API and
 * Auth URLs are public, but a pasted database URL, API key or service token in
 * the injected object would ship to every visitor, so it is rejected by key
 * name and by value shape. Only the key path is reported, never the value.
 */
const PUBLIC_CONFIG_SECRET_KEY = /(secret|password|passwd|token|api[_-]?key|apikey|service[_-]?(?:role|key)|database[_-]?url|connection[_-]?string|pgpassword|private[_-]?key|credential)/i;
const PUBLIC_CONFIG_SECRET_VALUE = /(postgres(?:ql)?:\/\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|service_role)/i;

export function findPublicConfigSecrets(value, path = "MATCHBRIEF_CONFIG", found = []) {
  if (!value || typeof value !== "object") return found;
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (PUBLIC_CONFIG_SECRET_KEY.test(key)) {
      found.push(childPath);
      continue;
    }
    if (typeof child === "string" && PUBLIC_CONFIG_SECRET_VALUE.test(child)) {
      found.push(childPath);
      continue;
    }
    if (child && typeof child === "object") findPublicConfigSecrets(child, childPath, found);
  }
  return found;
}

function neonEndpointId(value) {
  try {
    const host = new URL(String(value)).hostname;
    const match = host.match(/^(ep-[a-z0-9-]+)\.(?:neonauth|apirest)\./i);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function isCleanPublicUrl(value) {
  const text = String(value || "").trim();
  if (!isHttpsUrl(text)) return false;
  if (/[@?#\s]/.test(text.replace(/^https:\/\//i, ""))) return false;
  return true;
}

/**
 * Startup validation for the public-only runtime configuration. It returns
 * problems instead of throwing so the UI can show one honest status message.
 * A partial, mixed-branch or credential-bearing configuration is never treated
 * as demo mode: it blocks startup (fail closed).
 */
export function validatePublicConfig(raw = {}) {
  const problems = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, problems: ["MATCHBRIEF_CONFIG must be a plain object."] };
  }

  for (const path of findPublicConfigSecrets(raw)) {
    problems.push(`${path} looks like a server-side credential. Public browser configuration must only contain public URLs and flags.`);
  }

  const mode = raw.mode;
  if (mode !== undefined && !["auto", "demo", "neon", "appwrite"].includes(mode)) {
    problems.push("MATCHBRIEF_MODE must be one of auto, demo, neon or appwrite.");
  }

  if (raw.flags?.PAYMENT_ENABLED !== undefined && raw.flags.PAYMENT_ENABLED !== false) {
    problems.push("PAYMENT_ENABLED must remain false until billing is approved.");
  }

  const neon = raw.neon && typeof raw.neon === "object" ? raw.neon : {};
  const authUrl = String(neon.authUrl || "").trim();
  const dataApiUrl = String(neon.dataApiUrl || "").trim();
  const wantsNeon = mode === "neon" || Boolean(authUrl) || Boolean(dataApiUrl);

  if (wantsNeon) {
    if (!authUrl) problems.push("NEON_AUTH_URL is missing. Neon cannot start without the public Auth URL.");
    else if (!isCleanPublicUrl(authUrl)) problems.push("NEON_AUTH_URL must be a public https URL without credentials, a query string or a fragment.");
    if (!dataApiUrl) problems.push("NEON_DATA_API_URL is missing. Neon cannot start without the public Data API URL.");
    else if (!isCleanPublicUrl(dataApiUrl)) problems.push("NEON_DATA_API_URL must be a public https URL without credentials, a query string or a fragment.");

    const authEndpoint = neonEndpointId(authUrl);
    const dataEndpoint = neonEndpointId(dataApiUrl);
    if (authEndpoint && dataEndpoint && authEndpoint !== dataEndpoint) {
      problems.push(
        `NEON_AUTH_URL and NEON_DATA_API_URL point at different Neon endpoints (${authEndpoint} and ${dataEndpoint}). Use the same staging branch for both, or the app will mix branches.`,
      );
    }
    if (Boolean(authEndpoint) !== Boolean(dataEndpoint) && authUrl && dataApiUrl) {
      problems.push("One Neon URL is a Neon endpoint and the other is not. Both must come from the same staging branch.");
    }
  }

  return { ok: problems.length === 0, problems };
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
  for (const problem of validatePublicConfig(config).problems) {
    if (!problems.includes(problem)) problems.push(problem);
  }
  return { ok: problems.length === 0, problems };
}

/**
 * One honest environment message for the header banner. `reachable` is false
 * only when a configured backend failed its session call, so the UI never
 * claims a live database while the browser cannot reach it.
 */
export function describeEnvironment(config, { reachable = true } = {}) {
  const safety = assertProductionSafe(config);
  if (!safety.ok) {
    return {
      state: "misconfigured",
      title: "Configuration blocked",
      message: "The public MatchBrief configuration is incomplete or unsafe, so the app stopped before connecting. Nothing was saved and no demo data is shown.",
      problems: safety.problems,
    };
  }
  const mode = resolveMode(config);
  if (mode === "demo") {
    return {
      state: "demo",
      title: "Demo data",
      message: "This local sandbox uses fictitious sample providers. Nothing is saved to a remote database.",
      problems: [],
    };
  }
  if (!reachable) {
    return {
      state: "unreachable",
      title: "Backend unavailable",
      message: "A backend is configured but could not be reached. Sign-in and saved data are unavailable, and demo data is not shown while a backend is configured.",
      problems: [],
    };
  }
  if (mode === "neon") {
    return {
      state: "live",
      title: "Neon connected",
      message: "Neon staging is connected. Accounts and briefs are stored in the database. Email verification is required, and contact details are shared only after you approve a specific intro.",
      problems: [],
    };
  }
  return {
    state: "live",
    title: "Connected workspace",
    message: "A legacy connected workspace is active. Contact sharing and provider distribution remain disabled until the protected server functions are verified.",
    problems: [],
  };
}

export const config = mergeConfig(readRuntimeConfig());
