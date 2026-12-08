/**
 * MatchBrief protected API function.
 *
 * This is the only place where buyer contact details can be released. It must
 * be deployed only after the Appwrite free-tier function quota, environment
 * variables and document permissions are verified. Every sensitive action
 * fails closed when its explicit environment switch is not "true".
 */
import { createHash } from "node:crypto";
import { Client, Databases, Users, Query, ID, Permission, Role } from "node-appwrite";
import { matchProviders } from "./core/matching.js";
import { validateAbuseReport, validateBuyerSubmission, detectSpam, isDuplicateRequest } from "./core/validation.js";

const ENDPOINT = process.env.APPWRITE_ENDPOINT;
const PROJECT_ID = process.env.APPWRITE_PROJECT_ID;
const API_KEY = process.env.APPWRITE_API_KEY;
const DATABASE_ID = process.env.APPWRITE_DATABASE_ID || "matchbrief";
const MATCH_ENABLED = process.env.MATCHBRIEF_MATCH_ENABLED === "true";
const CONTACT_UNLOCK_ENABLED = process.env.MATCHBRIEF_CONTACT_UNLOCK_ENABLED === "true";
const ADMIN_ENABLED = process.env.MATCHBRIEF_ADMIN_ENABLED === "true";

const COLLECTIONS = {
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
  auditLog: "mb_audit_log",
  rateLimits: "mb_rate_limits",
};

const PLANS = {
  free: { opportunitiesLimit: 3, introRequestsLimit: 3 },
  growth: { opportunitiesLimit: 15, introRequestsLimit: 15 },
  scale: { opportunitiesLimit: 60, introRequestsLimit: 60 },
};

function client() {
  return new Client().setEndpoint(ENDPOINT).setProject(PROJECT_ID).setKey(API_KEY);
}

function json(res, status, body) {
  return res.json(body, status);
}

function fail(res, status, code, message) {
  return json(res, status, { ok: false, code, message });
}

function userId(req) {
  return req.headers?.["x-appwrite-user-id"] || "";
}

function truncate(value, max = 2000) {
  return String(value || "").slice(0, max);
}

function hashKey(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function parseBody(req) {
  if (req.bodyJson && typeof req.bodyJson === "object") return req.bodyJson;
  if (typeof req.body === "string" && req.body.trim()) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

function permissionsFor(userIds) {
  return Array.from(new Set(userIds.filter(Boolean))).flatMap((id) => [
    Permission.read(Role.user(id)),
  ]);
}

async function audit(databases, action, actorUserId, targetType, targetId, detail = "") {
  await databases.createDocument(DATABASE_ID, COLLECTIONS.auditLog, ID.unique(), {
    action: truncate(action, 80),
    actorUserId: actorUserId || null,
    targetType: truncate(targetType, 40),
    targetId: truncate(targetId, 120),
    detail: truncate(detail, 2000),
    createdAt: new Date().toISOString(),
  }, []);
}

async function isAdmin(users, userIdValue) {
  if (!userIdValue) return false;
  try {
    const user = await users.get(userIdValue);
    return Array.isArray(user.labels) && user.labels.includes("admin");
  } catch {
    return false;
  }
}

async function checkRateLimit(databases, key, limit, windowMs) {
  const now = Date.now();
  const id = hashKey(key);
  const windowStart = new Date(now).toISOString();
  const expiresAt = new Date(now + windowMs).toISOString();
  try {
    const document = await databases.getDocument(DATABASE_ID, COLLECTIONS.rateLimits, id);
    const started = Date.parse(document.windowStart || 0);
    if (!Number.isFinite(started) || now - started >= windowMs) {
      await databases.updateDocument(DATABASE_ID, COLLECTIONS.rateLimits, id, {
        windowStart,
        count: 1,
        expiresAt,
      });
      return { allowed: true, remaining: limit - 1, retryAfterMs: 0 };
    }
    if (document.count >= limit) {
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(0, started + windowMs - now) };
    }
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.rateLimits, id, {
      count: document.count + 1,
      expiresAt,
    });
    return { allowed: true, remaining: limit - document.count - 1, retryAfterMs: 0 };
  } catch (error) {
    if (error?.code !== 404) throw error;
    await databases.createDocument(DATABASE_ID, COLLECTIONS.rateLimits, id, {
      key: truncate(key, 160),
      action: truncate(key.split(":")[0], 80),
      windowStart,
      count: 1,
      expiresAt,
    }, []);
    return { allowed: true, remaining: limit - 1, retryAfterMs: 0 };
  }
}

async function membershipFor(databases, providerUserId) {
  const result = await databases.listDocuments(DATABASE_ID, COLLECTIONS.memberships, [
    Query.equal("providerUserId", providerUserId),
    Query.limit(1),
  ]);
  if (result.documents[0]) return result.documents[0];
  const now = new Date().toISOString();
  const plan = PLANS.free;
  return databases.createDocument(DATABASE_ID, COLLECTIONS.memberships, ID.unique(), {
    providerUserId,
    planId: "free",
    status: "active",
    opportunitiesUsed: 0,
    opportunitiesLimit: plan.opportunitiesLimit,
    introRequestsUsed: 0,
    introRequestsLimit: plan.introRequestsLimit,
    credits: 0,
    updatedAt: now,
  }, [Permission.read(Role.user(providerUserId))]);
}

async function createBuyerRequest({ databases, req, res, userIdValue }) {
  if (!MATCH_ENABLED) return fail(res, 503, "MATCHING_DISABLED", "Secure matching is not enabled. Nothing was saved.");
  const body = parseBody(req);
  const consent = body.consent || {};
  const validation = validateBuyerSubmission({
    brief: body.brief,
    contact: body.contact,
    consentContactShare: consent.contactShare === true || body.consentContactShare === true,
    consentPrivacy: consent.privacy === true || body.consentPrivacy === true,
    consentTerms: consent.terms === true || body.consentTerms === true,
    honeypot: body.honeypot || consent.honeypot || "",
  });
  if (!validation.ok) return json(res, 400, { ok: false, code: "VALIDATION", errors: validation.errors });
  const spam = detectSpam(validation.value.brief);
  if (spam.blocked) return fail(res, 400, "SPAM_BLOCKED", "This brief could not be accepted.");
  const rate = await checkRateLimit(databases, `buyer_request:${userIdValue}`, 5, 60 * 60 * 1000);
  if (!rate.allowed) return fail(res, 429, "RATE_LIMITED", "Too many briefs. Try again later.");
  const recent = await databases.listDocuments(DATABASE_ID, COLLECTIONS.buyerRequests, [
    Query.equal("ownerUserId", userIdValue),
    Query.orderDesc("createdAt"),
    Query.limit(10),
  ]);
  if (isDuplicateRequest(recent.documents, validation.value.brief, 10 * 60 * 1000)) {
    return fail(res, 409, "DUPLICATE", "An identical brief was submitted recently.");
  }

  const now = new Date().toISOString();
  const brief = validation.value.brief;
  const request = await databases.createDocument(DATABASE_ID, COLLECTIONS.buyerRequests, ID.unique(), {
    ownerUserId: userIdValue,
    ...brief,
    status: "matched",
    consentVersion: validation.value.consent.consentVersion,
    createdAt: now,
    updatedAt: now,
  }, [Permission.read(Role.user(userIdValue)), Permission.update(Role.user(userIdValue)), Permission.delete(Role.user(userIdValue))]);

  await databases.createDocument(DATABASE_ID, COLLECTIONS.requestContacts, ID.unique(), {
    ownerUserId: userIdValue,
    requestId: request.$id,
    ...validation.value.contact,
    consentVersion: validation.value.consent.consentVersion,
    createdAt: now,
  }, [Permission.read(Role.user(userIdValue)), Permission.update(Role.user(userIdValue)), Permission.delete(Role.user(userIdValue))]);

  const directory = await databases.listDocuments(DATABASE_ID, COLLECTIONS.providerDirectory, [
    Query.equal("verificationStatus", "verified"),
    Query.limit(100),
  ]);
  const directoryProviders = directory.documents.map((document) => ({ ...document, id: document.$id }));
  const providerById = new Map(directoryProviders.map((provider) => [provider.id, provider]));
  const result = matchProviders(brief, directoryProviders);
  const matches = [];
  for (const match of result.matches) {
    const matchRecord = await databases.createDocument(DATABASE_ID, COLLECTIONS.matches, ID.unique(), {
      ownerUserId: userIdValue,
      requestId: request.$id,
      providerId: match.providerId,
      providerName: match.provider.name,
      providerSlug: match.provider.slug,
      score: match.score,
      breakdownJson: JSON.stringify(match.breakdown),
      reasonsJson: JSON.stringify(match.reasons),
      uncertaintiesJson: JSON.stringify(match.uncertainties),
      status: "suggested",
      createdAt: now,
    }, [Permission.read(Role.user(userIdValue))]);
    const providerUserId = providerById.get(match.providerId)?.providerUserId;
    let opportunity = null;
    if (providerUserId) {
      const membership = await membershipFor(databases, providerUserId);
      if ((membership.opportunitiesUsed || 0) < (membership.opportunitiesLimit || 0)) {
        opportunity = await databases.createDocument(DATABASE_ID, COLLECTIONS.providerOpportunities, ID.unique(), {
          providerUserId,
          requestId: request.$id,
          matchId: matchRecord.$id,
          briefJson: JSON.stringify(brief),
          score: match.score,
          reasonsJson: JSON.stringify(match.reasons),
          uncertaintiesJson: JSON.stringify(match.uncertainties),
          status: "new",
          createdAt: now,
        }, [Permission.read(Role.user(providerUserId)), Permission.update(Role.user(providerUserId))]);
        await databases.updateDocument(DATABASE_ID, COLLECTIONS.memberships, membership.$id, {
          opportunitiesUsed: (membership.opportunitiesUsed || 0) + 1,
          updatedAt: now,
        });
      }
    }
    matches.push({
      ...matchRecord,
      provider: match.provider,
      opportunityCreated: Boolean(opportunity),
    });
  }
  await audit(databases, "buyer_request.created", userIdValue, "buyer_request", request.$id, `${matches.length} matches`);
  return json(res, 201, { ok: true, request, matches, meta: result.meta });
}

async function expressInterest({ databases, res, userIdValue, body }) {
  if (!CONTACT_UNLOCK_ENABLED) return fail(res, 503, "CONTACT_UNLOCK_DISABLED", "Contact sharing is not enabled. Nothing was saved.");
  const opportunityId = String(body.opportunityId || "");
  if (!opportunityId) return fail(res, 400, "VALIDATION", "opportunityId is required.");
  const rate = await checkRateLimit(databases, `intro:${userIdValue}`, 10, 24 * 60 * 60 * 1000);
  if (!rate.allowed) return fail(res, 429, "RATE_LIMITED", "Too many intro requests today.");
  let opportunity;
  try {
    opportunity = await databases.getDocument(DATABASE_ID, COLLECTIONS.providerOpportunities, opportunityId);
  } catch {
    return fail(res, 404, "NOT_FOUND", "Opportunity not found.");
  }
  if (opportunity.providerUserId !== userIdValue) return fail(res, 403, "FORBIDDEN", "This opportunity is not yours.");
  const existing = await databases.listDocuments(DATABASE_ID, COLLECTIONS.introRequests, [
    Query.equal("opportunityId", opportunityId),
    Query.equal("providerUserId", userIdValue),
    Query.limit(1),
  ]);
  if (existing.documents[0]) return fail(res, 409, "EXISTS", "You already expressed interest in this opportunity.");
  const request = await databases.getDocument(DATABASE_ID, COLLECTIONS.buyerRequests, opportunity.requestId);
  const membership = await membershipFor(databases, userIdValue);
  if ((membership.introRequestsUsed || 0) >= (membership.introRequestsLimit || 0)) {
    return fail(res, 402, "LIMIT_REACHED", "Your intro allowance is used up. Payments are disabled, so no upgrade can be purchased.");
  }
  const now = new Date().toISOString();
  const intro = await databases.createDocument(DATABASE_ID, COLLECTIONS.introRequests, ID.unique(), {
    opportunityId,
    requestId: opportunity.requestId,
    buyerUserId: request.ownerUserId,
    providerUserId: userIdValue,
    status: "requested",
    createdAt: now,
  }, permissionsFor([request.ownerUserId, userIdValue]));
  await databases.updateDocument(DATABASE_ID, COLLECTIONS.providerOpportunities, opportunityId, { status: "intro_requested" });
  await databases.updateDocument(DATABASE_ID, COLLECTIONS.memberships, membership.$id, {
    introRequestsUsed: (membership.introRequestsUsed || 0) + 1,
    updatedAt: now,
  });
  await audit(databases, "intro.requested", userIdValue, "intro", intro.$id, opportunity.requestId);
  return json(res, 201, { ok: true, intro });
}

async function approveIntro({ databases, res, userIdValue, body }) {
  if (!CONTACT_UNLOCK_ENABLED) return fail(res, 503, "CONTACT_UNLOCK_DISABLED", "Contact sharing is not enabled. Nothing was shared.");
  const introId = String(body.introRequestId || "");
  if (!introId) return fail(res, 400, "VALIDATION", "introRequestId is required.");
  let intro;
  try {
    intro = await databases.getDocument(DATABASE_ID, COLLECTIONS.introRequests, introId);
  } catch {
    return fail(res, 404, "NOT_FOUND", "Intro request not found.");
  }
  if (intro.buyerUserId !== userIdValue) return fail(res, 403, "FORBIDDEN", "This intro request is not yours.");
  if (intro.status !== "requested") return fail(res, 409, "INVALID_STATE", "This intro is no longer awaiting your decision.");
  const contacts = await databases.listDocuments(DATABASE_ID, COLLECTIONS.requestContacts, [
    Query.equal("requestId", intro.requestId),
    Query.equal("ownerUserId", userIdValue),
    Query.limit(1),
  ]);
  const contact = contacts.documents[0];
  if (!contact) return fail(res, 409, "CONTACT_MISSING", "The contact record for this brief is unavailable.");
  const now = new Date().toISOString();
  const share = await databases.createDocument(DATABASE_ID, COLLECTIONS.introShares, ID.unique(), {
    introRequestId: intro.$id,
    requestId: intro.requestId,
    buyerUserId: userIdValue,
    providerUserId: intro.providerUserId,
    contactName: contact.contactName,
    contactEmail: contact.contactEmail,
    contactPhone: contact.contactPhone || "",
    companyName: contact.companyName,
    consentVersion: contact.consentVersion,
    approvedAt: now,
  }, permissionsFor([userIdValue, intro.providerUserId]));
  await databases.updateDocument(DATABASE_ID, COLLECTIONS.introRequests, intro.$id, { status: "approved" });
  const opportunity = await databases.getDocument(DATABASE_ID, COLLECTIONS.providerOpportunities, intro.opportunityId);
  await databases.updateDocument(DATABASE_ID, COLLECTIONS.providerOpportunities, intro.opportunityId, { status: "approved" });
  if (opportunity.matchId) {
    await databases.updateDocument(DATABASE_ID, COLLECTIONS.matches, opportunity.matchId, { status: "approved" });
  }
  await audit(databases, "intro.approved", userIdValue, "intro", intro.$id, `Contact shared with ${intro.providerUserId}`);
  return json(res, 200, { ok: true, share });
}

async function declineIntro({ databases, res, userIdValue, body }) {
  const introId = String(body.introRequestId || "");
  let intro;
  try {
    intro = await databases.getDocument(DATABASE_ID, COLLECTIONS.introRequests, introId);
  } catch {
    return fail(res, 404, "NOT_FOUND", "Intro request not found.");
  }
  if (intro.buyerUserId !== userIdValue) return fail(res, 403, "FORBIDDEN", "This intro request is not yours.");
  if (intro.status !== "requested") return fail(res, 409, "INVALID_STATE", "This intro is no longer awaiting your decision.");
  await databases.updateDocument(DATABASE_ID, COLLECTIONS.introRequests, intro.$id, { status: "declined" });
  await databases.updateDocument(DATABASE_ID, COLLECTIONS.providerOpportunities, intro.opportunityId, { status: "declined" });
  await audit(databases, "intro.declined", userIdValue, "intro", intro.$id);
  return json(res, 200, { ok: true });
}

async function adminAction({ databases, users, res, userIdValue, body, action }) {
  if (!ADMIN_ENABLED) return fail(res, 503, "ADMIN_DISABLED", "Moderation is not enabled. Nothing was changed.");
  if (!(await isAdmin(users, userIdValue))) return fail(res, 403, "FORBIDDEN", "Admin access is required.");
  if (action === "admin_set_provider_status") {
    const status = String(body.status || "");
    if (!["pending", "verified", "suspended"].includes(status)) return fail(res, 400, "VALIDATION", "Invalid status.");
    const now = new Date().toISOString();
    const update = { verificationStatus: status };
    if (status === "verified") {
      update.verifiedAt = now;
      update.publishedAt = now;
    }
    const updated = await databases.updateDocument(DATABASE_ID, COLLECTIONS.providerDirectory, String(body.providerId || ""), update);
    await audit(databases, "admin.provider_status", userIdValue, "provider", String(body.providerId || ""), status);
    return json(res, 200, { ok: true, provider: updated });
  }
  if (action === "admin_resolve_abuse") {
    const status = String(body.status || "");
    if (!["open", "reviewing", "resolved", "dismissed"].includes(status)) return fail(res, 400, "VALIDATION", "Invalid status.");
    const updated = await databases.updateDocument(DATABASE_ID, COLLECTIONS.abuseReports, String(body.reportId || ""), {
      status,
      updatedAt: new Date().toISOString(),
    });
    await audit(databases, "admin.abuse_status", userIdValue, "abuse_report", String(body.reportId || ""), status);
    return json(res, 200, { ok: true, report: updated });
  }
  if (action === "get_admin_data") {
    const [pending, verified, reports, requests, auditLog] = await Promise.all([
      databases.listDocuments(DATABASE_ID, COLLECTIONS.providerDirectory, [Query.equal("verificationStatus", "pending"), Query.limit(100)]),
      databases.listDocuments(DATABASE_ID, COLLECTIONS.providerDirectory, [Query.equal("verificationStatus", "verified"), Query.limit(100)]),
      databases.listDocuments(DATABASE_ID, COLLECTIONS.abuseReports, [Query.orderDesc("createdAt"), Query.limit(100)]),
      databases.listDocuments(DATABASE_ID, COLLECTIONS.buyerRequests, [Query.orderDesc("createdAt"), Query.limit(100)]),
      databases.listDocuments(DATABASE_ID, COLLECTIONS.auditLog, [Query.orderDesc("createdAt"), Query.limit(100)]),
    ]);
    return json(res, 200, {
      ok: true,
      pendingProviders: pending.documents,
      verifiedProviders: verified.documents,
      abuseReports: reports.documents,
      requests: requests.documents.map((request) => ({
        id: request.$id,
        projectTitle: request.projectTitle,
        category: request.category,
        budgetBand: request.budgetBand,
        status: request.status,
        createdAt: request.createdAt,
      })),
      auditLog: auditLog.documents,
    });
  }
  return fail(res, 400, "UNKNOWN_ACTION", "Unknown admin action.");
}

export default async ({ req, res, log, error }) => {
  if (!ENDPOINT || !PROJECT_ID || !API_KEY) {
    return fail(res, 500, "NOT_CONFIGURED", "The function environment is not configured.");
  }
  const databases = new Databases(client());
  const users = new Users(client());
  const actor = userId(req);
  const body = parseBody(req);
  const action = String(body.action || req.path || "").replace(/^\//, "");
  if (!actor) return fail(res, 401, "AUTH_REQUIRED", "Sign in to continue.");

  try {
    switch (action) {
      case "create_buyer_request":
        return await createBuyerRequest({ databases, req, res, userIdValue: actor });
      case "express_interest":
        return await expressInterest({ databases, res, userIdValue: actor, body });
      case "approve_intro":
        return await approveIntro({ databases, res, userIdValue: actor, body });
      case "decline_intro":
        return await declineIntro({ databases, res, userIdValue: actor, body });
      case "admin_set_provider_status":
      case "admin_resolve_abuse":
      case "get_admin_data":
        return await adminAction({ databases, users, res, userIdValue: actor, body, action });
      default:
        return fail(res, 404, "UNKNOWN_ACTION", "Unknown action.");
    }
  } catch (caught) {
    error(caught?.message || "Unhandled function error");
    return fail(res, 500, "INTERNAL", "The action could not be completed.");
  }
};
