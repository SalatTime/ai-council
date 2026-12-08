// Dependency-free validation shared by the public-request Edge Function and
// the Node adapter tests. It deliberately keeps only the minimal request
// fields and rejects secret-shaped keys before anything reaches the database.

export const PUBLIC_FIELDS = Object.freeze([
  "toolName",
  "vendor",
  "website",
  "intendedUse",
  "businessPurpose",
  "dataClasses",
  "integrations",
  "accessMode",
  "externalSharing",
  "accountType",
  "vendorTerms",
  "ownerName",
  "budgetKnown",
  "budgetMonthly",
  "requesterName",
  "requesterEmail",
  "department",
]);

const FORBIDDEN_KEYS = new Set([
  "password",
  "passwd",
  "api_key",
  "apikey",
  "secret",
  "token",
  "access_token",
  "refresh_token",
  "card",
  "card_number",
  "cvv",
  "ssn",
  "private_key",
  "credentials",
]);

const DATA_CLASSES = new Set(["public", "internal", "confidential", "restricted"]);
const ACCESS_MODES = new Set(["read", "read_write", "autonomous_agent"]);
const ACCOUNT_TYPES = new Set(["managed_business", "free_personal", "unknown"]);
const TERMS_CLARITY = new Set(["clear", "unclear", "unknown"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HTTPS_RE = /^https:\/\/[^\s]+$/i;

const fail = (error) => ({ ok: false, error });
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizePublicRequest(input) {
  if (!isPlainObject(input)) return fail("INVALID_PAYLOAD");

  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) return fail("FORBIDDEN_FIELD");
  }

  const toolName = text(input.toolName, 120);
  const vendor = text(input.vendor, 120);
  const website = text(input.website, 200);
  const intendedUse = text(input.intendedUse, 2000);
  const businessPurpose = text(input.businessPurpose, 2000);
  const ownerName = text(input.ownerName, 120);
  const requesterName = text(input.requesterName, 120);
  const requesterEmail = text(input.requesterEmail, 254).toLowerCase();
  const department = text(input.department, 120);

  if (toolName.length < 2) return fail("INVALID_TOOL");
  if (vendor.length < 2) return fail("INVALID_VENDOR");
  if (website.length > 0 && !HTTPS_RE.test(website)) return fail("INVALID_WEBSITE");
  if (intendedUse.length < 10) return fail("INVALID_USE");
  if (businessPurpose.length < 8) return fail("INVALID_PURPOSE");
  if (requesterName.length < 2) return fail("INVALID_NAME");
  if (!EMAIL_RE.test(requesterEmail)) return fail("INVALID_EMAIL");
  if (department.length > 120) return fail("INVALID_DEPARTMENT");

  const accessMode = typeof input.accessMode === "string" ? input.accessMode : "read";
  if (!ACCESS_MODES.has(accessMode)) return fail("INVALID_ACCESS");

  const accountType = typeof input.accountType === "string" ? input.accountType : "unknown";
  if (!ACCOUNT_TYPES.has(accountType)) return fail("INVALID_ACCOUNT");

  const vendorTerms = typeof input.vendorTerms === "string" ? input.vendorTerms : "unknown";
  if (!TERMS_CLARITY.has(vendorTerms)) return fail("INVALID_TERMS");

  if (!Array.isArray(input.dataClasses) || input.dataClasses.length === 0) {
    return fail("INVALID_DATA_CLASSES");
  }
  const dataClasses = [...new Set(input.dataClasses)];
  if (dataClasses.some((value) => typeof value !== "string" || !DATA_CLASSES.has(value))) {
    return fail("INVALID_DATA_CLASSES");
  }

  let integrations = [];
  if (input.integrations != null) {
    if (!Array.isArray(input.integrations) || input.integrations.length > 10) {
      return fail("INVALID_CONNECTORS");
    }
    integrations = input.integrations.map((value) => text(value, 60));
    if (integrations.some((value) => value.length < 1)) return fail("INVALID_CONNECTORS");
  }

  let budgetMonthly = null;
  if (input.budgetKnown === true) {
    const amount = Number(input.budgetMonthly);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) {
      return fail("INVALID_BUDGET");
    }
    budgetMonthly = Math.round(amount * 100) / 100;
  }

  return {
    ok: true,
    value: {
      toolName,
      vendor,
      website,
      intendedUse,
      businessPurpose,
      dataClasses,
      integrations,
      accessMode,
      externalSharing: input.externalSharing === true,
      accountType,
      vendorTerms,
      ownerName,
      budgetKnown: input.budgetKnown === true,
      budgetMonthly,
      requesterName,
      requesterEmail,
      department,
    },
  };
}
