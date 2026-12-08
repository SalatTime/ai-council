/**
 * Local sandbox store used only when no backend is configured. It mirrors the
 * production repository contract and the privacy rules, but it is not a
 * backend: data stays in this browser and every screen labels it as a demo.
 */
import { matchProviders, toPublicProvider } from "./matching.js";
import {
  canAccessAdmin,
  canApproveIntro,
  canViewOpportunity,
  toAnonymizedBrief,
  toProviderOpportunityView,
} from "./permissions.js";
import {
  createRateLimiter,
  detectSpam,
  isDuplicateRequest,
  validateAbuseReport,
  validateBuyerSubmission,
  validateContactMessage,
  validatePassword,
  validateProviderProfile,
  isValidEmail,
} from "./validation.js";
import { PLANS } from "./schemas.js";

const STORAGE_KEY = "matchbrief.demo.v1";

export function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

export function createBrowserStorage(storage = globalThis.localStorage) {
  try {
    const probe = "__matchbrief_probe__";
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return createMemoryStorage();
  }
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function nowIso(now) {
  return new Date(now()).toISOString();
}

function randomHex(cryptoImpl, bytes = 16) {
  const array = new Uint8Array(bytes);
  cryptoImpl.getRandomValues(array);
  return Array.from(array, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(cryptoImpl, password, salt) {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await cryptoImpl.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function defaultIdFactory(prefix) {
  const suffix = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${suffix}`;
}

function publicProviderList(providers) {
  return providers.map((provider) => toPublicProvider(provider));
}

function initialMembership(providerUserId, createdAt) {
  const free = PLANS.find((plan) => plan.id === "free");
  return {
    id: `membership_${providerUserId}`,
    providerUserId,
    planId: "free",
    status: "active",
    opportunitiesUsed: 0,
    opportunitiesLimit: free.includedOpportunities,
    introRequestsUsed: 0,
    introRequestsLimit: free.includedIntroRequests,
    credits: 0,
    createdAt,
    updatedAt: createdAt,
  };
}

export function createDemoStore({
  seedProviders = [],
  storage = createMemoryStorage(),
  now = () => Date.now(),
  cryptoImpl = globalThis.crypto,
  idFactory = defaultIdFactory,
} = {}) {
  if (!cryptoImpl?.subtle) throw new Error("Web Crypto is required for the demo store.");
  const timestamps = { now };

  const stored = (() => {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();

  const state = stored || {
    users: [],
    profiles: [],
    providers: [],
    providerDirectory: seedProviders.map((provider) => ({ ...provider })),
    buyerRequests: [],
    requestContacts: [],
    matches: [],
    opportunities: [],
    introRequests: [],
    introShares: [],
    memberships: [],
    abuseReports: [],
    contactMessages: [],
    auditLog: [],
    sessionUserId: null,
    demoAdminUserId: null,
  };

  const buyerRequestLimiter = createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000, now });
  const introLimiter = createRateLimiter({ limit: 10, windowMs: 24 * 60 * 60 * 1000, now });
  const abuseLimiter = createRateLimiter({ limit: 3, windowMs: 60 * 60 * 1000, now });
  const contactLimiter = createRateLimiter({ limit: 3, windowMs: 60 * 60 * 1000, now });

  function persist() {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // The in-memory state remains usable if browser storage is unavailable.
    }
  }

  function audit(action, actorUserId, targetType, targetId, detail = "") {
    state.auditLog.push({
      id: idFactory("audit"),
      action,
      actorUserId: actorUserId || null,
      targetType,
      targetId: targetId || null,
      detail,
      createdAt: nowIso(now),
    });
  }

  function findUser(userId) {
    return state.users.find((user) => user.id === userId) || null;
  }

  function sessionUser() {
    const user = findUser(state.sessionUserId);
    if (!user) return null;
    const isAdmin = state.demoAdminUserId === user.id;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      labels: isAdmin ? ["admin", "demo"] : ["demo"],
      demo: true,
    };
  }

  function requireSession() {
    const user = sessionUser();
    if (!user) {
      const error = new Error("Sign in to continue.");
      error.code = "AUTH_REQUIRED";
      throw error;
    }
    return user;
  }

  function requireAdmin() {
    const user = requireSession();
    if (!canAccessAdmin(user)) {
      const error = new Error("Admin access is required.");
      error.code = "FORBIDDEN";
      throw error;
    }
    return user;
  }

  function getMembershipRecord(userId) {
    let membership = state.memberships.find((item) => item.providerUserId === userId);
    if (!membership) {
      membership = initialMembership(userId, nowIso(now));
      state.memberships.push(membership);
    }
    return membership;
  }

  return {
    mode: "demo",

    getSession() {
      return sessionUser();
    },

    async signUp({ email, password, name, role = "buyer" }) {
      const normalizedEmail = String(email || "").trim().toLowerCase();
      const errors = [];
      if (!isValidEmail(normalizedEmail)) errors.push({ field: "email", code: "invalid_email", message: "Enter a valid email address." });
      if (!["buyer", "provider", "both"].includes(role)) errors.push({ field: "role", code: "invalid_choice", message: "Choose an account type." });
      const passwordErrors = validatePassword(password);
      errors.push(...passwordErrors);
      if (!String(name || "").trim() || String(name).trim().length > 80) {
        errors.push({ field: "name", code: "length", message: "Enter your name (80 characters or fewer)." });
      }
      if (state.users.some((user) => user.email === normalizedEmail)) {
        errors.push({ field: "email", code: "exists", message: "An account with this email already exists." });
      }
      if (errors.length) return { ok: false, errors };

      const salt = randomHex(cryptoImpl);
      const passwordHash = await hashPassword(cryptoImpl, password, salt);
      const user = {
        id: idFactory("user"),
        email: normalizedEmail,
        name: String(name).trim(),
        role,
        salt,
        passwordHash,
        createdAt: nowIso(now),
      };
      state.users.push(user);
      state.profiles.push({ id: idFactory("profile"), userId: user.id, role, displayName: user.name, createdAt: user.createdAt });
      state.sessionUserId = user.id;
      if (role === "provider" || role === "both") getMembershipRecord(user.id);
      audit("account.created", user.id, "user", user.id, role);
      persist();
      return { ok: true, user: sessionUser() };
    },

    async signIn({ email, password }) {
      const normalizedEmail = String(email || "").trim().toLowerCase();
      const user = state.users.find((item) => item.email === normalizedEmail);
      if (!user) return { ok: false, errors: [{ field: "email", code: "invalid_credentials", message: "Email or password is incorrect." }] };
      const hash = await hashPassword(cryptoImpl, String(password || ""), user.salt);
      if (hash !== user.passwordHash) {
        return { ok: false, errors: [{ field: "password", code: "invalid_credentials", message: "Email or password is incorrect." }] };
      }
      state.sessionUserId = user.id;
      persist();
      return { ok: true, user: sessionUser() };
    },

    signOut() {
      state.sessionUserId = null;
      state.demoAdminUserId = null;
      persist();
      return { ok: true };
    },

    startDemoSession(role = "buyer") {
      if (role === "provider") {
        const provider = state.providerDirectory[0];
        if (!provider) return { ok: false, errors: [{ field: "role", code: "no_seed", message: "No demo provider is available." }] };
        let user = findUser(provider.providerUserId);
        if (!user) {
          user = {
            id: provider.providerUserId,
            email: "demo-provider@matchbrief.example",
            name: provider.name,
            role: "provider",
            salt: "demo",
            passwordHash: "demo",
            createdAt: nowIso(now),
            demo: true,
          };
          state.users.push(user);
          state.profiles.push({ id: idFactory("profile"), userId: user.id, role: "provider", displayName: user.name, createdAt: user.createdAt });
        }
        state.sessionUserId = user.id;
        getMembershipRecord(user.id);
        audit("demo.provider_session", user.id, "user", user.id, "Local sandbox only");
        persist();
        return { ok: true, user: sessionUser() };
      }

      let user = state.users.find((item) => item.id === "demo_buyer");
      if (!user) {
        user = {
          id: "demo_buyer",
          email: "demo-buyer@matchbrief.example",
          name: "Demo Buyer",
          role: "buyer",
          salt: "demo",
          passwordHash: "demo",
          createdAt: nowIso(now),
          demo: true,
        };
        state.users.push(user);
        state.profiles.push({ id: idFactory("profile"), userId: user.id, role: "buyer", displayName: user.name, createdAt: user.createdAt });
      }
      state.sessionUserId = user.id;
      audit("demo.buyer_session", user.id, "user", user.id, "Local sandbox only");
      persist();
      return { ok: true, user: sessionUser() };
    },

    enableDemoAdmin() {
      const user = requireSession();
      state.demoAdminUserId = user.id;
      audit("demo.admin_enabled", user.id, "user", user.id, "Demo moderation preview only");
      persist();
      return { ok: true, user: sessionUser() };
    },

    listProviderDirectory(filters = {}) {
      const search = String(filters.search || "").trim().toLowerCase();
      const results = state.providerDirectory
        .filter((provider) => provider.verificationStatus === "verified")
        .filter((provider) => !filters.category || provider.categories.includes(filters.category))
        .filter((provider) => !filters.region || provider.regions.includes(filters.region) || provider.regions.includes("global"))
        .filter((provider) => !filters.language || provider.languages.includes(filters.language))
        .filter((provider) => !filters.coverage || provider.coverage.includes(filters.coverage))
        .filter((provider) => !filters.availability || provider.availability === filters.availability)
        .filter((provider) => {
          if (!search) return true;
          return [provider.name, provider.tagline, provider.description, ...provider.capabilities, ...provider.categories]
            .join(" ")
            .toLowerCase()
            .includes(search);
        })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return publicProviderList(results);
    },

    getProviderBySlug(slug) {
      const provider = state.providerDirectory.find((item) => item.slug === slug && item.verificationStatus === "verified");
      return provider ? toPublicProvider(provider) : null;
    },

    async getMyProviderProfile() {
      const user = requireSession();
      const provider = state.providerDirectory.find((item) => item.providerUserId === user.id);
      return provider ? toPublicProvider(provider) : null;
    },

    submitProviderProfile(input) {
      const user = requireSession();
      if (!["provider", "both"].includes(user.role)) {
        return { ok: false, errors: [{ field: "role", code: "forbidden", message: "Sign in with a provider account to create a provider profile." }] };
      }
      const validation = validateProviderProfile(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const existing = state.providerDirectory.find((item) => item.providerUserId === user.id);
      if (existing && existing.verificationStatus === "verified") {
        return { ok: false, errors: [{ field: "profile", code: "exists", message: "A verified provider profile already exists for this account." }] };
      }
      const profile = {
        ...validation.value,
        id: existing?.id || idFactory("prov"),
        providerUserId: user.id,
        verificationStatus: "pending",
        verifiedAt: null,
        publishedAt: null,
        createdAt: existing?.createdAt || nowIso(now),
        updatedAt: nowIso(now),
      };
      state.providers.push(profile);
      const index = state.providerDirectory.findIndex((item) => item.providerUserId === user.id);
      if (index >= 0) state.providerDirectory[index] = profile;
      else state.providerDirectory.push(profile);
      getMembershipRecord(user.id);
      audit("provider.submitted", user.id, "provider", profile.id, "Pending verification");
      persist();
      return { ok: true, profile: toPublicProvider(profile), status: "pending" };
    },

    createBuyerRequest(input) {
      const user = requireSession();
      if (!["buyer", "both"].includes(user.role)) {
        return { ok: false, errors: [{ field: "role", code: "forbidden", message: "Sign in with a buyer account to submit a brief." }] };
      }
      const rate = buyerRequestLimiter.check(user.id);
      if (!rate.allowed) {
        return { ok: false, errors: [{ field: "rate", code: "rate_limited", message: `Too many briefs. Try again in ${Math.ceil(rate.retryAfterMs / 60000)} minutes.` }] };
      }
      const validation = validateBuyerSubmission(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const spam = detectSpam(validation.value.brief);
      if (spam.blocked) {
        return { ok: false, errors: [{ field: "brief", code: "spam", message: "This brief could not be accepted. Remove links or contact MatchBrief support." }] };
      }
      if (isDuplicateRequest(state.buyerRequests.filter((item) => item.buyerUserId === user.id), validation.value.brief, 10 * 60 * 1000, now())) {
        return { ok: false, errors: [{ field: "brief", code: "duplicate", message: "An identical brief was submitted recently. Edit it or wait before trying again." }] };
      }

      const createdAt = nowIso(now);
      const request = {
        id: idFactory("req"),
        buyerUserId: user.id,
        ...validation.value.brief,
        status: "matched",
        consentContactShare: true,
        consentVersion: validation.value.consent.consentVersion,
        createdAt,
        updatedAt: createdAt,
      };
      state.buyerRequests.push(request);
      state.requestContacts.push({
        id: idFactory("contact"),
        requestId: request.id,
        buyerUserId: user.id,
        ...validation.value.contact,
        consentVersion: validation.value.consent.consentVersion,
        createdAt,
      });

      const result = matchProviders(validation.value.brief, state.providerDirectory);
      const matches = result.matches.map((match) => {
        const record = {
          id: idFactory("match"),
          buyerUserId: user.id,
          requestId: request.id,
          providerId: match.providerId,
          score: match.score,
          breakdown: match.breakdown,
          reasons: match.reasons,
          uncertainties: match.uncertainties,
          status: "suggested",
          createdAt,
        };
        state.matches.push(record);
        const provider = state.providerDirectory.find((item) => item.id === match.providerId);
        if (provider) {
          state.opportunities.push({
            id: idFactory("opp"),
            providerUserId: provider.providerUserId,
            requestId: request.id,
            matchId: record.id,
            brief: toAnonymizedBrief(validation.value.brief),
            score: match.score,
            reasons: match.reasons,
            uncertainties: match.uncertainties,
            status: "new",
            createdAt,
          });
          const membership = getMembershipRecord(provider.providerUserId);
          membership.opportunitiesUsed += 1;
          membership.updatedAt = createdAt;
        }
        return { ...record, provider: match.provider };
      });

      audit("buyer_request.created", user.id, "buyer_request", request.id, `${matches.length} matches`);
      persist();
      return {
        ok: true,
        request: { ...request },
        matches,
        meta: result.meta,
        disclaimer: "Demo sandbox: this brief stays in this browser and was not sent to a remote database.",
      };
    },

    listBuyerRequests() {
      const user = requireSession();
      return state.buyerRequests
        .filter((request) => request.buyerUserId === user.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .map((request) => {
          const matches = state.matches
            .filter((match) => match.requestId === request.id && match.buyerUserId === user.id)
            .map((match) => {
              const provider = state.providerDirectory.find((item) => item.id === match.providerId);
              return { ...match, provider: provider ? toPublicProvider(provider) : null };
            });
          const contact = state.requestContacts.find((item) => item.requestId === request.id && item.buyerUserId === user.id);
          return { ...request, matches, contact: contact ? { ...contact } : null };
        });
    },

    listBuyerIntros() {
      const user = requireSession();
      return state.introRequests
        .filter((intro) => intro.buyerUserId === user.id)
        .map((intro) => {
          const provider = state.providerDirectory.find((item) => item.providerUserId === intro.providerUserId);
          return { ...intro, provider: provider ? toPublicProvider(provider) : null };
        });
    },

    listProviderOpportunities() {
      const user = requireSession();
      if (!["provider", "both"].includes(user.role)) return [];
      return state.opportunities
        .filter((opportunity) => opportunity.providerUserId === user.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .map((opportunity) => {
          const intro = state.introRequests.find((item) => item.opportunityId === opportunity.id && item.providerUserId === user.id);
          const share = intro
            ? state.introShares.find((item) => item.introRequestId === intro.id && item.providerUserId === user.id)
            : null;
          return { ...toProviderOpportunityView(opportunity, share), intro: intro ? { ...intro } : null };
        });
    },

    expressInterest(opportunityId) {
      const user = requireSession();
      const opportunity = state.opportunities.find((item) => item.id === opportunityId);
      if (!canViewOpportunity(user, opportunity)) {
        return { ok: false, errors: [{ field: "opportunity", code: "forbidden", message: "This opportunity is not available to your account." }] };
      }
      if (state.introRequests.some((intro) => intro.opportunityId === opportunityId && intro.providerUserId === user.id)) {
        return { ok: false, errors: [{ field: "opportunity", code: "exists", message: "You already expressed interest in this opportunity." }] };
      }
      const rate = introLimiter.check(user.id);
      if (!rate.allowed) return { ok: false, errors: [{ field: "rate", code: "rate_limited", message: "Too many intro requests today. Try again later." }] };
      const membership = getMembershipRecord(user.id);
      if (membership.introRequestsUsed >= membership.introRequestsLimit) {
        return { ok: false, errors: [{ field: "credits", code: "limit_reached", message: "Your free intro allowance is used up. Payments are disabled, so no upgrade can be purchased." }] };
      }
      const intro = {
        id: idFactory("intro"),
        opportunityId,
        requestId: opportunity.requestId,
        buyerUserId: opportunity.buyerUserId || state.buyerRequests.find((item) => item.id === opportunity.requestId)?.buyerUserId,
        providerUserId: user.id,
        status: "requested",
        createdAt: nowIso(now),
      };
      state.introRequests.push(intro);
      opportunity.status = "intro_requested";
      membership.introRequestsUsed += 1;
      membership.updatedAt = nowIso(now);
      audit("intro.requested", user.id, "intro", intro.id, opportunity.requestId);
      persist();
      return { ok: true, intro: { ...intro } };
    },

    approveIntro(introRequestId) {
      const user = requireSession();
      const intro = state.introRequests.find((item) => item.id === introRequestId);
      if (!canApproveIntro(user, intro)) {
        return { ok: false, errors: [{ field: "intro", code: "forbidden", message: "This intro request does not belong to your account." }] };
      }
      if (intro.status !== "requested") {
        return { ok: false, errors: [{ field: "intro", code: "invalid_state", message: "This intro is no longer awaiting your decision." }] };
      }
      const contact = state.requestContacts.find((item) => item.requestId === intro.requestId && item.buyerUserId === user.id);
      if (!contact) return { ok: false, errors: [{ field: "contact", code: "missing", message: "The contact record for this brief is unavailable." }] };
      const approvedAt = nowIso(now);
      const share = {
        id: idFactory("share"),
        introRequestId: intro.id,
        requestId: intro.requestId,
        buyerUserId: user.id,
        providerUserId: intro.providerUserId,
        contactName: contact.contactName,
        contactEmail: contact.contactEmail,
        contactPhone: contact.contactPhone,
        companyName: contact.companyName,
        approvedAt,
        consentVersion: contact.consentVersion,
      };
      state.introShares.push(share);
      intro.status = "approved";
      const match = state.matches.find((item) => item.requestId === intro.requestId && item.providerId === state.providerDirectory.find((provider) => provider.providerUserId === intro.providerUserId)?.id);
      if (match) match.status = "approved";
      const opportunity = state.opportunities.find((item) => item.id === intro.opportunityId);
      if (opportunity) opportunity.status = "approved";
      audit("intro.approved", user.id, "intro", intro.id, `Contact shared with ${intro.providerUserId}`);
      persist();
      return { ok: true, share: { ...share } };
    },

    declineIntro(introRequestId) {
      const user = requireSession();
      const intro = state.introRequests.find((item) => item.id === introRequestId);
      if (!canApproveIntro(user, intro)) {
        return { ok: false, errors: [{ field: "intro", code: "forbidden", message: "This intro request does not belong to your account." }] };
      }
      if (intro.status !== "requested") {
        return { ok: false, errors: [{ field: "intro", code: "invalid_state", message: "This intro is no longer awaiting your decision." }] };
      }
      intro.status = "declined";
      audit("intro.declined", user.id, "intro", intro.id);
      persist();
      return { ok: true };
    },

    async requestPasswordRecovery({ email }) {
      if (!isValidEmail(email)) {
        return { ok: false, errors: [{ field: "email", code: "invalid_email", message: "Enter a valid email address." }] };
      }
      return {
        ok: true,
        demo: true,
        message: "Demo accounts do not send email. Use the demo access buttons on the sign-in page, or connect a backend to enable password recovery.",
      };
    },

    async resetPassword() {
      return { ok: false, code: "DEMO_MODE", message: "Password reset is not available in the local demo sandbox." };
    },

    getMembership() {
      const user = requireSession();
      const membership = getMembershipRecord(user.id);
      const plan = PLANS.find((item) => item.id === membership.planId) || PLANS[0];
      return { ...membership, plan };
    },

    requestPlanChange(planId) {
      const user = requireSession();
      audit("billing.blocked", user.id, "membership", user.id, `Requested ${planId}; PAYMENT_ENABLED=false`);
      persist();
      return {
        ok: false,
        code: "PAYMENTS_DISABLED",
        message: "Payments are disabled in this pilot. No subscription or charge was created. A manual pilot activation is available only after legal review.",
      };
    },

    createAbuseReport(input) {
      const user = sessionUser();
      const rate = abuseLimiter.check(user?.id || "anonymous");
      if (!rate.allowed) return { ok: false, errors: [{ field: "rate", code: "rate_limited", message: "Too many reports. Try again later." }] };
      const validation = validateAbuseReport(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const report = {
        id: idFactory("report"),
        reporterUserId: user?.id || null,
        ...validation.value,
        status: "open",
        createdAt: nowIso(now),
      };
      state.abuseReports.push(report);
      audit("abuse.reported", user?.id || null, report.targetType, report.targetId, report.reason);
      persist();
      return { ok: true, report: { ...report } };
    },

    createContactMessage(input) {
      const rate = contactLimiter.check(sessionUser()?.id || "anonymous");
      if (!rate.allowed) return { ok: false, errors: [{ field: "rate", code: "rate_limited", message: "Too many messages. Try again later." }] };
      const validation = validateContactMessage(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const message = { id: idFactory("message"), ...validation.value, status: "new", createdAt: nowIso(now) };
      state.contactMessages.push(message);
      audit("contact.message", sessionUser()?.id || null, "contact_message", message.id, message.topic);
      persist();
      return { ok: true, message: { ...message } };
    },

    getAdminData() {
      const user = requireAdmin();
      return {
        pendingProviders: state.providerDirectory.filter((provider) => provider.verificationStatus === "pending").map(toPublicProvider),
        verifiedProviders: state.providerDirectory.filter((provider) => provider.verificationStatus === "verified").map(toPublicProvider),
        abuseReports: clone(state.abuseReports),
        requests: state.buyerRequests.map((request) => ({
          id: request.id,
          category: request.category,
          projectTitle: request.projectTitle,
          budgetBand: request.budgetBand,
          status: request.status,
          createdAt: request.createdAt,
        })),
        auditLog: clone(state.auditLog).slice(-100).reverse(),
        admin: { id: user.id, demo: true },
      };
    },

    adminSetProviderStatus(providerId, status) {
      const user = requireAdmin();
      if (!["pending", "verified", "suspended"].includes(status)) {
        return { ok: false, errors: [{ field: "status", code: "invalid_choice", message: "Choose a valid status." }] };
      }
      const provider = state.providerDirectory.find((item) => item.id === providerId);
      if (!provider) return { ok: false, errors: [{ field: "provider", code: "not_found", message: "Provider not found." }] };
      provider.verificationStatus = status;
      provider.verifiedAt = status === "verified" ? nowIso(now) : provider.verifiedAt;
      provider.publishedAt = status === "verified" ? nowIso(now) : provider.publishedAt;
      audit("admin.provider_status", user.id, "provider", providerId, status);
      persist();
      return { ok: true, provider: toPublicProvider(provider) };
    },

    adminResolveAbuse(reportId, status) {
      const user = requireAdmin();
      if (!["open", "reviewing", "resolved", "dismissed"].includes(status)) {
        return { ok: false, errors: [{ field: "status", code: "invalid_choice", message: "Choose a valid report status." }] };
      }
      const report = state.abuseReports.find((item) => item.id === reportId);
      if (!report) return { ok: false, errors: [{ field: "report", code: "not_found", message: "Report not found." }] };
      report.status = status;
      report.updatedAt = nowIso(now);
      audit("admin.abuse_status", user.id, "abuse_report", reportId, status);
      persist();
      return { ok: true, report: { ...report } };
    },

    exportMyData() {
      const user = requireSession();
      const requests = state.buyerRequests.filter((item) => item.buyerUserId === user.id);
      const contacts = state.requestContacts.filter((item) => item.buyerUserId === user.id);
      const intros = state.introRequests.filter((item) => item.buyerUserId === user.id || item.providerUserId === user.id);
      return {
        exportedAt: nowIso(now),
        account: { id: user.id, email: user.email, name: user.name, role: user.role },
        requests: clone(requests),
        contacts: clone(contacts),
        introRequests: clone(intros),
        opportunities: clone(state.opportunities.filter((item) => item.providerUserId === user.id)),
        auditEvents: clone(state.auditLog.filter((item) => item.actorUserId === user.id)),
      };
    },

    deleteMyDemoData() {
      const user = requireSession();
      state.buyerRequests = state.buyerRequests.filter((item) => item.buyerUserId !== user.id);
      state.requestContacts = state.requestContacts.filter((item) => item.buyerUserId !== user.id);
      state.matches = state.matches.filter((item) => item.buyerUserId !== user.id);
      state.opportunities = state.opportunities.filter((item) => item.providerUserId !== user.id);
      state.introRequests = state.introRequests.filter((item) => item.buyerUserId !== user.id && item.providerUserId !== user.id);
      state.introShares = state.introShares.filter((item) => item.buyerUserId !== user.id && item.providerUserId !== user.id);
      audit("account.demo_data_deleted", user.id, "user", user.id);
      persist();
      return { ok: true };
    },

    _state: state,
    _timestamps: timestamps,
  };
}
