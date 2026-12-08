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

const NEON_HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NEON_ENDPOINT_LABEL = /^ep-[a-z0-9][a-z0-9-]*$/;
const NEON_SERVICE = { auth: "neonauth", dataApi: "apirest" };
// First-party service suffixes. The official SDK derives
// `ep-<id>.neonauth.<region>.aws.neon.build` / `ep-<id>.apirest.<region>.aws.neon.build`
// (packages/neon-js/src/client/derive-urls.ts), while the staging project here
// uses `ep-<id>.<service>.<cell>.<region>.aws.neon.tech`. Both end in one of
// these suffixes, which only Neon controls.
const NEON_SERVICE_SUFFIXES = [".neon.tech", ".neon.build"];
const NEON_SERVICE_PATH = { neonauth: "/auth", apirest: "/rest/v1" };

/**
 * The browser sends the user's email and password to `neon.authUrl` and the
 * session JWT to `neon.dataApiUrl`, so both hosts must be Neon-managed
 * endpoints. Anything else - an arbitrary https host, a lookalike suffix such
 * as `ep-x.neonauth.attacker.example`, or a host with credentials, a query or a
 * fragment - fails closed before a client is constructed.
 *
 * Shape (Neon-managed): https://ep-<id>.<neonauth|apirest>.<labels>.neon.tech|neon.build/<path>
 * The host must end at a first-party Neon suffix, the service label must match
 * the URL's role, both URLs must share one endpoint id and the same remaining
 * suffix (the SDK derives both from one base URL, so a mismatch means two
 * deployments were mixed).
 *
 * Uncertainty: the SDK's `deriveUrls` option and object form let wrappers such
 * as a self-hosted proxy choose other hosts. That is not authority for this app
 * to send passwords and JWTs to an arbitrary host. A custom proxy would need an
 * explicit, separately tested allowlist entry; "any https URL" is never enough.
 */
export function parseNeonPublicUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const hostname = url.hostname.toLowerCase();
  if (!NEON_SERVICE_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return null;
  const labels = hostname.split(".");
  if (labels.length < 4) return null;
  if (!labels.every((label) => NEON_HOST_LABEL.test(label))) return null;
  const endpointId = labels[0];
  if (!NEON_ENDPOINT_LABEL.test(endpointId)) return null;
  const service = labels[1];
  const pathname = url.pathname.replace(/\/+$/, "");
  const expectedPath = NEON_SERVICE_PATH[service];
  const stripped = expectedPath && pathname.endsWith(expectedPath) ? pathname.slice(0, -expectedPath.length) : "";
  // The documented shape is /<database>/auth and /<database>/rest/v1, so the
  // database segment must be present: a root-only /auth or /rest/v1 names no
  // database and is rejected.
  const pathBase = /^\/[^/]/.test(stripped) ? stripped : null;
  return {
    endpointId,
    service,
    suffix: labels.slice(2).join("."),
    pathname,
    pathBase,
    port: url.port,
    hostname,
  };
}

/**
 * Single source of truth for "these two public URLs form one usable Neon
 * endpoint pair". Both `validatePublicConfig()` and `isNeonConfigured()` call
 * it, so the startup message and the internal predicate can never drift apart.
 */
export function neonPublicConfigProblems(neon = {}) {
  const authUrl = String(neon.authUrl || "").trim();
  const dataApiUrl = String(neon.dataApiUrl || "").trim();
  const problems = [];
  const auth = parseNeonPublicUrl(authUrl);
  const data = parseNeonPublicUrl(dataApiUrl);

  if (authUrl && !auth) {
    problems.push(
      "NEON_AUTH_URL must be a Neon-managed Auth endpoint (https://ep-<id>.neonauth.<region>.neon.tech/...). The browser sends the user's email, password and session to this host, so an arbitrary or lookalike host is refused.",
    );
  }
  if (dataApiUrl && !data) {
    problems.push(
      "NEON_DATA_API_URL must be a Neon-managed Data API endpoint (https://ep-<id>.apirest.<region>.neon.tech/...). The browser sends the session JWT to this host, so an arbitrary or lookalike host is refused.",
    );
  }
  if (auth && auth.service !== NEON_SERVICE.auth) {
    problems.push("NEON_AUTH_URL must use the neonauth host label, not another Neon service.");
  }
  if (data && data.service !== NEON_SERVICE.dataApi) {
    problems.push("NEON_DATA_API_URL must use the apirest host label, not another Neon service.");
  }
  if (auth && auth.service === NEON_SERVICE.auth && auth.pathBase === null) {
    problems.push("NEON_AUTH_URL must include the database segment before /auth, for example /<database>/auth.");
  }
  if (data && data.service === NEON_SERVICE.dataApi && data.pathBase === null) {
    problems.push("NEON_DATA_API_URL must include the database segment before /rest/v1, for example /<database>/rest/v1.");
  }
  if (auth && auth.port && auth.port !== "443") {
    problems.push("NEON_AUTH_URL must use the default https port; a public deployment does not need a custom port.");
  }
  if (data && data.port && data.port !== "443") {
    problems.push("NEON_DATA_API_URL must use the default https port; a public deployment does not need a custom port.");
  }
  if (auth && data) {
    if (auth.endpointId !== data.endpointId) {
      problems.push(
        `NEON_AUTH_URL and NEON_DATA_API_URL point at different Neon endpoints (${auth.endpointId} and ${data.endpointId}). Use the same staging branch for both, or the app will mix branches.`,
      );
    }
    if (auth.suffix !== data.suffix) {
      problems.push(
        `NEON_AUTH_URL and NEON_DATA_API_URL sit on different Neon domains (${auth.suffix} and ${data.suffix}). Both must come from the same Neon deployment.`,
      );
    }
    if (auth.pathBase !== null && data.pathBase !== null && auth.pathBase !== data.pathBase) {
      problems.push(
        `NEON_AUTH_URL and NEON_DATA_API_URL point at different databases (${auth.pathBase || "/"} and ${data.pathBase || "/"}). Both must use the same database path.`,
      );
    }
  }
  return problems;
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

    problems.push(...neonPublicConfigProblems(neon));
  }

  return { ok: problems.length === 0, problems };
}

export function isNeonConfigured(config) {
  const neon = config?.neon;
  if (!neon) return false;
  const authUrl = String(neon.authUrl || "").trim();
  const dataApiUrl = String(neon.dataApiUrl || "").trim();
  if (!authUrl || !dataApiUrl) return false;
  return neonPublicConfigProblems(neon).length === 0;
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
    problems.push("Neon is selected but NEON_AUTH_URL and NEON_DATA_API_URL are not both valid Neon-managed endpoints on the same endpoint id. The app must fail closed, not fall back to demo data.");
  }
  for (const problem of validatePublicConfig(config).problems) {
    if (!problems.includes(problem)) problems.push(problem);
  }
  return { ok: problems.length === 0, problems };
}

/**
 * One honest environment message for the header banner.
 *
 * `reachable` is false only when a configured backend failed its session call.
 * `databaseVerified` is false when the Data API has not answered anything yet
 * in this page session: a guest whose Auth call returned 401 has proved only
 * that Auth is reachable, not that the database is. Claiming "stored in the
 * database" at that point overstates the connection, so the banner says what
 * was actually observed.
 */
export function describeEnvironment(config, { reachable = true, databaseVerified = true } = {}) {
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
  if (mode === "neon" && !databaseVerified) {
    return {
      state: "auth-only",
      title: "Neon Auth reachable",
      message: "Neon Auth is reachable. Database access is verified when you sign in or perform a permitted action; nothing has been read from or written to the database yet.",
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
