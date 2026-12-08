import test from "node:test";
import assert from "node:assert/strict";
import {
  createRateLimiter,
  detectSpam,
  isDuplicateRequest,
  isValidEmail,
  isValidHttpsUrl,
  isValidPhone,
  normalizeEmail,
  normalizeText,
  slugify,
  validateAbuseReport,
  validateBrief,
  validateBuyerSubmission,
  validateContact,
  validateContactMessage,
  validatePassword,
  validateProviderProfile,
} from "../js/validation.js";
import { validBrief, validContact, validConsent, validProvider, validSubmission } from "./helpers.js";

test("a valid brief passes validation and is normalized", () => {
  const result = validateBrief({ ...validBrief, projectTitle: "  Accessible   site  " });
  assert.equal(result.ok, true);
  assert.equal(result.value.projectTitle, "Accessible site");
});

test("brief requires a category, capabilities, budget, timeline, coverage, region, language and availability", () => {
  const result = validateBrief({});
  assert.equal(result.ok, false);
  const fields = new Set(result.errors.map((error) => error.field));
  for (const field of ["category", "capabilities", "budgetBand", "timeline", "coverage", "region", "language", "availability", "projectTitle", "projectSummary"]) {
    assert.ok(fields.has(field), `missing ${field}`);
  }
});

test("capabilities must belong to the selected category", () => {
  const result = validateBrief({ ...validBrief, capabilities: ["ios_development"] });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.field === "capabilities" && error.code === "invalid_choice"));
});

test("duplicate and excessive capabilities are rejected", () => {
  assert.equal(validateBrief({ ...validBrief, capabilities: ["frontend_development", "frontend_development"] }).ok, false);
  assert.equal(validateBrief({ ...validBrief, capabilities: [] }).ok, false);
  const tooMany = ["frontend_development", "backend_development", "cms_build", "accessibility", "web_performance", "api_integration", "frontend_development", "backend_development", "cms_build"];
  assert.equal(validateBrief({ ...validBrief, capabilities: tooMany }).ok, false);
});

test("project title and summary lengths are enforced", () => {
  assert.equal(validateBrief({ ...validBrief, projectTitle: "abc" }).ok, false);
  assert.equal(validateBrief({ ...validBrief, projectSummary: "too short" }).ok, false);
  assert.equal(validateBrief({ ...validBrief, projectSummary: "x".repeat(2001) }).ok, false);
});

test("website must be https when provided", () => {
  assert.equal(validateBrief({ ...validBrief, website: "http://example.com" }).ok, false);
  assert.equal(validateBrief({ ...validBrief, website: "https://example.com" }).ok, true);
  assert.equal(validateBrief({ ...validBrief, website: "" }).ok, true);
});

test("valid contact passes; invalid email and phone fail", () => {
  assert.equal(validateContact(validContact).ok, true);
  assert.equal(validateContact({ ...validContact, contactEmail: "not-an-email" }).ok, false);
  assert.equal(validateContact({ ...validContact, contactPhone: "abc" }).ok, false);
  assert.equal(validateContact({ ...validContact, contactPhone: "" }).ok, true);
  assert.equal(validateContact({ ...validContact, companyName: "" }).ok, false);
});

test("consent is required and honeypot blocks submission", () => {
  assert.equal(validateBuyerSubmission(validSubmission).ok, true);
  assert.equal(validateBuyerSubmission({ ...validSubmission, consentContactShare: false }).ok, false);
  assert.equal(validateBuyerSubmission({ ...validSubmission, consentPrivacy: false }).ok, false);
  assert.equal(validateBuyerSubmission({ ...validSubmission, consentTerms: false }).ok, false);
  assert.equal(validateBuyerSubmission({ ...validSubmission, honeypot: "bot" }).ok, false);
});

test("valid buyer submission normalizes email and records consent version", () => {
  const result = validateBuyerSubmission({ ...validSubmission, contact: { ...validContact, contactEmail: " ALEX@BUYER.EXAMPLE " } });
  assert.equal(result.ok, true);
  assert.equal(result.value.contact.contactEmail, "alex@buyer.example");
  assert.equal(result.value.consent.contactShare, true);
  assert.equal(result.value.consent.consentVersion, "2026-12-pilot");
});

test("provider profile requires all matching fields and consents", () => {
  assert.equal(validateProviderProfile(validProvider).ok, true);
  assert.equal(validateProviderProfile({ ...validProvider, categories: [] }).ok, false);
  assert.equal(validateProviderProfile({ ...validProvider, capabilities: ["ios_development"] }).ok, false);
  assert.equal(validateProviderProfile({ ...validProvider, website: "ftp://example.com" }).ok, false);
  assert.equal(validateProviderProfile({ ...validProvider, consentTerms: false }).ok, false);
  assert.equal(validateProviderProfile({ ...validProvider, consentVerification: false }).ok, false);
  assert.equal(validateProviderProfile({ ...validProvider, foundedYear: 1800 }).ok, false);
  assert.equal(validateProviderProfile({ ...validProvider, foundedYear: 2030 }).ok, false);
});

test("provider profile ignores client-supplied verification status", () => {
  const result = validateProviderProfile({ ...validProvider, verificationStatus: "verified", publishedAt: "2020-01-01" });
  assert.equal(result.ok, true);
  assert.equal(result.value.verificationStatus, undefined);
  assert.equal(result.value.publishedAt, undefined);
});

test("provider slug is derived safely", () => {
  const result = validateProviderProfile({ ...validProvider, name: "Café & Co. Studio" });
  assert.equal(result.ok, true);
  assert.equal(result.value.slug, "cafe-co-studio");
});

test("abuse report validation requires target, reason and detail", () => {
  const valid = { targetType: "provider", targetId: "prov_1", reason: "spam", details: "This profile repeatedly sends unrelated messages to buyers.", reporterEmail: "a@b.example", honeypot: "" };
  assert.equal(validateAbuseReport(valid).ok, true);
  assert.equal(validateAbuseReport({ ...valid, targetType: "bad" }).ok, false);
  assert.equal(validateAbuseReport({ ...valid, details: "short" }).ok, false);
  assert.equal(validateAbuseReport({ ...valid, reason: "bad" }).ok, false);
  assert.equal(validateAbuseReport({ ...valid, honeypot: "x" }).ok, false);
});

test("contact message validation requires a topic and a real message", () => {
  const valid = { name: "Alex", email: "alex@example.com", topic: "general", message: "I have a question about how matching works.", honeypot: "" };
  assert.equal(validateContactMessage(valid).ok, true);
  assert.equal(validateContactMessage({ ...valid, topic: "bad" }).ok, false);
  assert.equal(validateContactMessage({ ...valid, message: "short" }).ok, false);
});

test("password policy rejects short, long, whitespace and common passwords", () => {
  assert.equal(validatePassword("short").length > 0, true);
  assert.equal(validatePassword("x".repeat(129)).length > 0, true);
  assert.equal(validatePassword(" leading-space-pass").length > 0, true);
  assert.equal(validatePassword("password").length > 0, true);
  assert.equal(validatePassword("a-long-unique-password-42").length, 0);
});

test("normalizers strip control characters and collapse whitespace", () => {
  assert.equal(normalizeText("  hello\u0000   world  "), "hello world");
  assert.equal(normalizeEmail("  ALEX@EXAMPLE.COM "), "alex@example.com");
  assert.equal(slugify("Café & Co. Studio"), "cafe-co-studio");
  assert.equal(isValidEmail("a@b.co"), true);
  assert.equal(isValidEmail("a@b"), false);
  assert.equal(isValidHttpsUrl("https://example.com"), true);
  assert.equal(isValidHttpsUrl("http://example.com"), false);
  assert.equal(isValidPhone("+1 555 010 2030"), true);
  assert.equal(isValidPhone("call me"), false);
});

test("rate limiter allows up to the limit and reports retry time", () => {
  let now = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: () => now });
  assert.equal(limiter.check("user").allowed, true);
  assert.equal(limiter.check("user").allowed, true);
  const blocked = limiter.check("user");
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  now = 1001;
  assert.equal(limiter.check("user").allowed, true);
});

test("spam detection blocks honeypot and too many links", () => {
  assert.equal(detectSpam({ honeypot: "bot" }).blocked, true);
  assert.equal(detectSpam({ projectSummary: "https://a.example https://b.example https://c.example https://d.example" }).blocked, true);
  assert.equal(detectSpam({ projectSummary: "A normal project summary with one link https://a.example" }).blocked, false);
});

test("duplicate detection only looks inside the time window", () => {
  const now = Date.parse("2026-12-08T10:00:00.000Z");
  const existing = [{ projectTitle: validBrief.projectTitle, projectSummary: validBrief.projectSummary, createdAt: new Date(now - 60000).toISOString() }];
  assert.equal(isDuplicateRequest(existing, validBrief, 10 * 60 * 1000, now), true);
  assert.equal(isDuplicateRequest(existing, validBrief, 1000, now), false);
  assert.equal(isDuplicateRequest(existing, { ...validBrief, projectTitle: "Different" }, 10 * 60 * 1000, now), false);
});
