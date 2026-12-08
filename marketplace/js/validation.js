/**
 * Runtime validation for all MatchBrief inputs. Validators are pure, return a
 * result object and never throw for ordinary user mistakes.
 */
import {
  ABUSE_REASON_IDS,
  AVAILABILITY_IDS,
  BUDGET_BAND_IDS,
  CAPABILITY_IDS,
  CATEGORY_IDS,
  COVERAGE_IDS,
  LANGUAGE_IDS,
  REGION_IDS,
  TEAM_SIZE_IDS,
  TIMELINE_IDS,
  getCategory,
} from "./schemas.js";

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9 ().-]{6,19}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const URL_RE = /^https:\/\/[^\s<>"']{3,300}$/i;

export class ValidationError extends Error {
  constructor(errors, message = "Validation failed") {
    super(message);
    this.name = "ValidationError";
    this.errors = errors;
  }
}

export function normalizeText(value, maxLength = 4000) {
  if (typeof value !== "string") return "";
  return value
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function normalizeMultiline(value, maxLength = 4000) {
  if (typeof value !== "string") return "";
  return value
    .replace(CONTROL_CHARS, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLength);
}

export function normalizeEmail(value) {
  return normalizeText(value, 254).toLowerCase();
}

export function isValidEmail(value) {
  const email = normalizeEmail(value);
  if (email.length < 5 || email.length > 254) return false;
  if (email.includes("..")) return false;
  return EMAIL_RE.test(email);
}

export function isValidPhone(value) {
  if (!value) return true;
  return PHONE_RE.test(String(value).trim());
}

export function isValidHttpsUrl(value) {
  const text = String(value || "").trim();
  if (!URL_RE.test(text)) return false;
  try {
    const parsed = new URL(text);
    return parsed.protocol === "https:" && Boolean(parsed.hostname.includes("."));
  } catch {
    return false;
  }
}

export function isValidSlug(value) {
  return typeof value === "string" && value.length >= 3 && value.length <= 80 && SLUG_RE.test(value);
}

export function slugify(value) {
  return normalizeText(value, 120)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function isString(value, min, max) {
  if (typeof value !== "string") return false;
  const length = value.trim().length;
  return length >= min && length <= max;
}

function isEnum(value, allowed) {
  return typeof value === "string" && allowed.includes(value);
}

function isArrayOfEnums(value, allowed, min, max) {
  if (!Array.isArray(value)) return false;
  if (value.length < min || value.length > max) return false;
  if (new Set(value).size !== value.length) return false;
  return value.every((item) => isEnum(item, allowed));
}

function add(errors, field, code, message) {
  errors.push({ field, code, message });
}

export function validatePassword(password) {
  const errors = [];
  const value = typeof password === "string" ? password : "";
  if (value.length < 12) {
    add(errors, "password", "too_short", "Use at least 12 characters.");
  }
  if (value.length > 128) {
    add(errors, "password", "too_long", "Use no more than 128 characters.");
  }
  if (/^\s|\s$/.test(value)) {
    add(errors, "password", "whitespace", "Do not start or end your password with a space.");
  }
  const weak = ["password", "123456789012", "qwertyuiopas", "letmein12345", "matchbrief12"];
  if (weak.includes(value.toLowerCase())) {
    add(errors, "password", "too_common", "Choose a less common password.");
  }
  return errors;
}

export function validateBrief(input) {
  const errors = [];
  const source = input && typeof input === "object" ? input : {};

  const category = source.category;
  if (!isEnum(category, CATEGORY_IDS)) {
    add(errors, "category", "invalid_choice", "Choose a service category.");
  }

  const capabilities = Array.isArray(source.capabilities) ? source.capabilities : [];
  if (capabilities.length < 1 || capabilities.length > 8) {
    add(errors, "capabilities", "count", "Choose between 1 and 8 capabilities.");
  } else if (new Set(capabilities).size !== capabilities.length) {
    add(errors, "capabilities", "duplicate", "Remove duplicate capabilities.");
  } else {
    const categoryDef = getCategory(category);
    const allowed = categoryDef ? categoryDef.capabilities : CAPABILITY_IDS;
    if (!capabilities.every((item) => allowed.includes(item))) {
      add(errors, "capabilities", "invalid_choice", "Choose capabilities that belong to the selected category.");
    }
  }

  if (!isEnum(source.budgetBand, BUDGET_BAND_IDS)) {
    add(errors, "budgetBand", "invalid_choice", "Choose a budget band.");
  }
  if (!isEnum(source.timeline, TIMELINE_IDS)) {
    add(errors, "timeline", "invalid_choice", "Choose a delivery timeline.");
  }
  if (!isEnum(source.coverage, COVERAGE_IDS)) {
    add(errors, "coverage", "invalid_choice", "Choose how you want to work with a provider.");
  }
  if (!isEnum(source.region, REGION_IDS)) {
    add(errors, "region", "invalid_choice", "Choose your region.");
  }
  if (!isEnum(source.language, LANGUAGE_IDS)) {
    add(errors, "language", "invalid_choice", "Choose your working language.");
  }
  if (!isEnum(source.availability, AVAILABILITY_IDS) || source.availability === "not_available") {
    add(errors, "availability", "invalid_choice", "Choose when you need the provider to start.");
  }

  if (!isString(source.projectTitle, 4, 120)) {
    add(errors, "projectTitle", "length", "Give the project a title between 4 and 120 characters.");
  }
  if (!isString(source.projectSummary, 30, 2000)) {
    add(errors, "projectSummary", "length", "Describe the project in 30 to 2,000 characters.");
  }
  if (source.companyName && !isString(source.companyName, 2, 120)) {
    add(errors, "companyName", "length", "Company name must be between 2 and 120 characters.");
  }
  if (source.website && !isValidHttpsUrl(source.website)) {
    add(errors, "website", "invalid_url", "Enter a valid https:// website or leave it blank.");
  }
  if (source.notes && !isString(source.notes, 0, 1000)) {
    add(errors, "notes", "length", "Notes must be 1,000 characters or fewer.");
  }

  return {
    ok: errors.length === 0,
    errors,
    value: {
      category,
      capabilities: [...capabilities],
      budgetBand: source.budgetBand,
      timeline: source.timeline,
      coverage: source.coverage,
      region: source.region,
      language: source.language,
      availability: source.availability,
      projectTitle: normalizeText(source.projectTitle, 120),
      projectSummary: normalizeMultiline(source.projectSummary, 2000),
      companyName: normalizeText(source.companyName, 120),
      website: normalizeText(source.website, 300),
      notes: normalizeMultiline(source.notes, 1000),
    },
  };
}

export function validateContact(input) {
  const errors = [];
  const source = input && typeof input === "object" ? input : {};

  if (!isString(source.contactName, 2, 80)) {
    add(errors, "contactName", "length", "Enter the name of the person providers should reply to.");
  }
  if (!isValidEmail(source.contactEmail)) {
    add(errors, "contactEmail", "invalid_email", "Enter a valid email address.");
  }
  if (source.contactPhone && !isValidPhone(source.contactPhone)) {
    add(errors, "contactPhone", "invalid_phone", "Enter a valid phone number or leave it blank.");
  }
  if (!isString(source.companyName, 2, 120)) {
    add(errors, "companyName", "length", "Enter your company or organisation name.");
  }
  if (source.contactRole && !isString(source.contactRole, 2, 80)) {
    add(errors, "contactRole", "length", "Role must be 80 characters or fewer.");
  }

  return {
    ok: errors.length === 0,
    errors,
    value: {
      contactName: normalizeText(source.contactName, 80),
      contactEmail: normalizeEmail(source.contactEmail),
      contactPhone: normalizeText(source.contactPhone, 20),
      companyName: normalizeText(source.companyName, 120),
      contactRole: normalizeText(source.contactRole, 80),
    },
  };
}

export function validateConsent(input) {
  const errors = [];
  const source = input && typeof input === "object" ? input : {};
  if (source.consentContactShare !== true) {
    add(errors, "consentContactShare", "required", "Confirm that MatchBrief may share your contact details after you approve an intro.");
  }
  if (source.consentPrivacy !== true) {
    add(errors, "consentPrivacy", "required", "Confirm that you have read the privacy notice.");
  }
  if (source.consentTerms !== true) {
    add(errors, "consentTerms", "required", "Confirm that you accept the terms of use.");
  }
  if (source.honeypot) {
    add(errors, "honeypot", "spam", "This submission could not be accepted.");
  }
  return { ok: errors.length === 0, errors };
}

export function validateBuyerSubmission(input) {
  const source = input && typeof input === "object" ? input : {};
  const briefResult = validateBrief(source.brief);
  const contactResult = validateContact(source.contact);
  const consentResult = validateConsent(source);
  const errors = [...briefResult.errors, ...contactResult.errors, ...consentResult.errors];
  return {
    ok: errors.length === 0,
    errors,
    value: {
      brief: briefResult.value,
      contact: contactResult.value,
      consent: {
        contactShare: source.consentContactShare === true,
        privacy: source.consentPrivacy === true,
        terms: source.consentTerms === true,
        consentVersion: "2026-12-pilot",
      },
    },
  };
}

export function validateProviderProfile(input) {
  const errors = [];
  const source = input && typeof input === "object" ? input : {};

  if (!isString(source.name, 2, 120)) {
    add(errors, "name", "length", "Enter your company or studio name.");
  }
  if (!isString(source.tagline, 10, 160)) {
    add(errors, "tagline", "length", "Add a one-line tagline between 10 and 160 characters.");
  }
  if (!isString(source.description, 50, 3000)) {
    add(errors, "description", "length", "Describe your work in 50 to 3,000 characters.");
  }
  if (!isValidHttpsUrl(source.website)) {
    add(errors, "website", "invalid_url", "Enter a valid https:// website.");
  }
  if (!isArrayOfEnums(source.categories, CATEGORY_IDS, 1, 3)) {
    add(errors, "categories", "invalid_choice", "Choose between 1 and 3 categories.");
  }

  const capabilities = Array.isArray(source.capabilities) ? source.capabilities : [];
  const allowed = Array.isArray(source.categories)
    ? source.categories.flatMap((category) => (getCategory(category)?.capabilities || []))
    : CAPABILITY_IDS;
  if (capabilities.length < 1 || capabilities.length > 12) {
    add(errors, "capabilities", "count", "Choose between 1 and 12 capabilities.");
  } else if (new Set(capabilities).size !== capabilities.length) {
    add(errors, "capabilities", "duplicate", "Remove duplicate capabilities.");
  } else if (!capabilities.every((item) => allowed.includes(item))) {
    add(errors, "capabilities", "invalid_choice", "Choose capabilities that belong to your selected categories.");
  }

  if (!isArrayOfEnums(source.budgetBands, BUDGET_BAND_IDS, 1, 5)) {
    add(errors, "budgetBands", "invalid_choice", "Choose at least one budget band.");
  }
  if (!isArrayOfEnums(source.timelines, TIMELINE_IDS, 1, 4)) {
    add(errors, "timelines", "invalid_choice", "Choose at least one delivery timeline.");
  }
  if (!isArrayOfEnums(source.coverage, COVERAGE_IDS, 1, 4)) {
    add(errors, "coverage", "invalid_choice", "Choose at least one coverage mode.");
  }
  if (!isArrayOfEnums(source.regions, REGION_IDS, 1, 7)) {
    add(errors, "regions", "invalid_choice", "Choose at least one region.");
  }
  if (!isArrayOfEnums(source.languages, LANGUAGE_IDS, 1, 10)) {
    add(errors, "languages", "invalid_choice", "Choose at least one working language.");
  }
  if (!isEnum(source.availability, AVAILABILITY_IDS) || source.availability === "not_available") {
    add(errors, "availability", "invalid_choice", "Choose your current availability.");
  }
  if (!isEnum(source.teamSize, TEAM_SIZE_IDS)) {
    add(errors, "teamSize", "invalid_choice", "Choose your team size.");
  }
  const foundedYear = Number(source.foundedYear);
  const currentYear = new Date().getUTCFullYear();
  if (!Number.isInteger(foundedYear) || foundedYear < 1900 || foundedYear > currentYear) {
    add(errors, "foundedYear", "invalid_year", `Enter a year between 1900 and ${currentYear}.`);
  }
  if (!isValidEmail(source.contactEmail)) {
    add(errors, "contactEmail", "invalid_email", "Enter a valid business email.");
  }
  if (source.contactPhone && !isValidPhone(source.contactPhone)) {
    add(errors, "contactPhone", "invalid_phone", "Enter a valid phone number or leave it blank.");
  }
  if (source.consentTerms !== true) {
    add(errors, "consentTerms", "required", "Accept the provider terms to continue.");
  }
  if (source.consentVerification !== true) {
    add(errors, "consentVerification", "required", "Confirm that MatchBrief may verify your business details.");
  }
  if (source.honeypot) {
    add(errors, "honeypot", "spam", "This submission could not be accepted.");
  }

  const name = normalizeText(source.name, 120);
  return {
    ok: errors.length === 0,
    errors,
    value: {
      name,
      slug: slugify(source.slug || name),
      tagline: normalizeText(source.tagline, 160),
      description: normalizeMultiline(source.description, 3000),
      website: normalizeText(source.website, 300),
      categories: Array.isArray(source.categories) ? [...source.categories] : [],
      capabilities: [...capabilities],
      budgetBands: Array.isArray(source.budgetBands) ? [...source.budgetBands] : [],
      timelines: Array.isArray(source.timelines) ? [...source.timelines] : [],
      coverage: Array.isArray(source.coverage) ? [...source.coverage] : [],
      regions: Array.isArray(source.regions) ? [...source.regions] : [],
      languages: Array.isArray(source.languages) ? [...source.languages] : [],
      availability: source.availability,
      teamSize: source.teamSize,
      foundedYear,
      contactEmail: normalizeEmail(source.contactEmail),
      contactPhone: normalizeText(source.contactPhone, 20),
      consentTerms: true,
      consentVerification: true,
    },
  };
}

export function validateAbuseReport(input) {
  const errors = [];
  const source = input && typeof input === "object" ? input : {};
  if (!["provider", "buyer_request", "user", "other"].includes(source.targetType)) {
    add(errors, "targetType", "invalid_choice", "Choose what you are reporting.");
  }
  if (!isString(source.targetId, 1, 120)) {
    add(errors, "targetId", "length", "Identify the profile, request or user you are reporting.");
  }
  if (!isEnum(source.reason, ABUSE_REASON_IDS)) {
    add(errors, "reason", "invalid_choice", "Choose a reason for the report.");
  }
  if (!isString(source.details, 20, 2000)) {
    add(errors, "details", "length", "Describe what happened in 20 to 2,000 characters.");
  }
  if (source.reporterEmail && !isValidEmail(source.reporterEmail)) {
    add(errors, "reporterEmail", "invalid_email", "Enter a valid email or leave it blank.");
  }
  if (source.honeypot) {
    add(errors, "honeypot", "spam", "This submission could not be accepted.");
  }
  return {
    ok: errors.length === 0,
    errors,
    value: {
      targetType: source.targetType,
      targetId: normalizeText(source.targetId, 120),
      reason: source.reason,
      details: normalizeMultiline(source.details, 2000),
      reporterEmail: source.reporterEmail ? normalizeEmail(source.reporterEmail) : "",
    },
  };
}

export function validateContactMessage(input) {
  const errors = [];
  const source = input && typeof input === "object" ? input : {};
  if (!isString(source.name, 2, 80)) {
    add(errors, "name", "length", "Enter your name.");
  }
  if (!isValidEmail(source.email)) {
    add(errors, "email", "invalid_email", "Enter a valid email address.");
  }
  if (!["general", "provider", "privacy", "security", "press"].includes(source.topic)) {
    add(errors, "topic", "invalid_choice", "Choose a topic.");
  }
  if (!isString(source.message, 20, 2000)) {
    add(errors, "message", "length", "Write a message between 20 and 2,000 characters.");
  }
  if (source.honeypot) {
    add(errors, "honeypot", "spam", "This submission could not be accepted.");
  }
  return {
    ok: errors.length === 0,
    errors,
    value: {
      name: normalizeText(source.name, 80),
      email: normalizeEmail(source.email),
      topic: source.topic,
      message: normalizeMultiline(source.message, 2000),
    },
  };
}

export function createRateLimiter({ limit, windowMs, now = () => Date.now() }) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("limit must be a positive integer");
  if (!Number.isInteger(windowMs) || windowMs < 1) throw new Error("windowMs must be a positive integer");
  const buckets = new Map();

  return {
    check(key) {
      const current = now();
      const bucket = buckets.get(key);
      if (!bucket || current >= bucket.resetAt) {
        buckets.set(key, { count: 1, resetAt: current + windowMs });
        return { allowed: true, remaining: limit - 1, retryAfterMs: 0 };
      }
      if (bucket.count >= limit) {
        return { allowed: false, remaining: 0, retryAfterMs: Math.max(0, bucket.resetAt - current) };
      }
      bucket.count += 1;
      return { allowed: true, remaining: limit - bucket.count, retryAfterMs: 0 };
    },
    reset(key) {
      buckets.delete(key);
    },
    size() {
      return buckets.size;
    },
  };
}

export function detectSpam(input) {
  const source = input && typeof input === "object" ? input : {};
  const reasons = [];
  if (source.honeypot) reasons.push("honeypot");
  const text = `${source.projectTitle || ""}\n${source.projectSummary || ""}\n${source.details || ""}\n${source.message || ""}`;
  const links = (text.match(/https?:\/\//gi) || []).length;
  if (links > 3) reasons.push("too_many_links");
  if (/(.)\1{11,}/.test(text)) reasons.push("repeated_characters");
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length > 40 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.75) {
    reasons.push("mostly_uppercase");
  }
  const words = text.toLowerCase().match(/[a-z]{4,}/g) || [];
  if (words.length > 40) {
    const unique = new Set(words);
    if (unique.size / words.length < 0.18) reasons.push("repetitive_text");
  }
  return { blocked: reasons.includes("honeypot") || reasons.includes("too_many_links"), reasons };
}

export function isDuplicateRequest(existing, candidate, windowMs = 10 * 60 * 1000, now = Date.now()) {
  if (!Array.isArray(existing)) return false;
  const title = normalizeText(candidate?.projectTitle, 120).toLowerCase();
  const summary = normalizeMultiline(candidate?.projectSummary, 2000).toLowerCase();
  return existing.some((request) => {
    const createdAt = Date.parse(request.createdAt || 0);
    if (!Number.isFinite(createdAt) || now - createdAt > windowMs) return false;
    return (
      normalizeText(request.projectTitle, 120).toLowerCase() === title &&
      normalizeMultiline(request.projectSummary, 2000).toLowerCase() === summary
    );
  });
}

export function validatePlanChange(input) {
  const source = input && typeof input === "object" ? input : {};
  const errors = [];
  if (!["free", "growth", "scale"].includes(source.planId)) {
    add(errors, "planId", "invalid_choice", "Choose a plan.");
  }
  return { ok: errors.length === 0, errors, value: { planId: source.planId } };
}
