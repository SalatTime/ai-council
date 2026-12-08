/**
 * Appwrite-backed repository contract. Reads are allowed once the project is
 * configured. Writes that affect distribution, contact sharing, membership or
 * moderation are routed through the protected MatchBrief function and fail
 * closed when that function is not explicitly enabled.
 */
import { Query, createAppwriteClient } from "./appwrite.js";
import { matchProviders, toPublicProvider } from "./matching.js";
import { ownerPermissions, readOnlyOwnerPermissions, toProviderOpportunityView } from "./permissions.js";
import {
  validateAbuseReport,
  validateBuyerSubmission,
  validateContactMessage,
  validateProviderProfile,
} from "./validation.js";
import { PLANS } from "./schemas.js";

function disabled(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function listFrom(result) {
  return Array.isArray(result?.documents) ? result.documents : [];
}

export function createAppwriteStore({ config, client = null, fetchImpl = globalThis.fetch } = {}) {
  const appwrite = client || createAppwriteClient({ config, fetchImpl });
  const flags = config.flags || {};
  const collections = config.appwrite.collections;

  async function currentUser() {
    const account = await appwrite.account.get();
    if (!account) return null;
    return {
      id: account.$id,
      email: account.email,
      name: account.name,
      labels: Array.isArray(account.labels) ? account.labels : [],
      demo: false,
    };
  }

  function requireUser(user) {
    if (!user) throw disabled("AUTH_REQUIRED", "Sign in to continue.");
    return user;
  }

  function requireFunction(flag, action, payload) {
    if (flags[flag] !== true) {
      throw disabled(
        "FUNCTION_DISABLED",
        "This action needs the protected server-side function. It is disabled until the Appwrite free-tier quota and permissions are verified. Nothing was saved.",
      );
    }
    return appwrite.functions.execute("api", { action, ...payload });
  }

  async function membershipFor(user) {
    const result = await appwrite.databases.listDocuments("memberships", [
      Query.equal("providerUserId", user.id),
      Query.limit(1),
    ]);
    const record = listFrom(result)[0];
    const plan = PLANS.find((item) => item.id === (record?.planId || "free")) || PLANS[0];
    return {
      ...(record || {
        providerUserId: user.id,
        planId: "free",
        status: "active",
        opportunitiesUsed: 0,
        opportunitiesLimit: plan.includedOpportunities,
        introRequestsUsed: 0,
        introRequestsLimit: plan.includedIntroRequests,
        credits: 0,
      }),
      plan,
    };
  }

  return {
    mode: "appwrite",

    async getSession() {
      return currentUser();
    },

    async signUp({ email, password, name, role = "buyer" }) {
      await appwrite.account.create({ email, password, name });
      await appwrite.account.createEmailSession({ email, password });
      const user = await currentUser();
      if (user) {
        await appwrite.databases.createDocument(
          "profiles",
          { userId: user.id, role, displayName: name, createdAt: new Date().toISOString() },
          { permissions: ownerPermissions(user.id) },
        );
      }
      return { ok: true, user };
    },

    async signIn({ email, password }) {
      await appwrite.account.createEmailSession({ email, password });
      return { ok: true, user: await currentUser() };
    },

    async signOut() {
      await appwrite.account.deleteCurrentSession();
      return { ok: true };
    },

    async startDemoSession() {
      return { ok: false, errors: [{ field: "mode", code: "demo_disabled", message: "The demo sandbox is only available when no backend is configured." }] };
    },

    async listProviderDirectory(filters = {}) {
      const queries = [Query.equal("verificationStatus", "verified"), Query.limit(100), Query.orderAsc("name")];
      if (filters.category) queries.push(Query.contains("categories", filters.category));
      if (filters.region) queries.push(Query.contains("regions", filters.region));
      if (filters.language) queries.push(Query.contains("languages", filters.language));
      if (filters.coverage) queries.push(Query.contains("coverage", filters.coverage));
      if (filters.availability) queries.push(Query.equal("availability", filters.availability));
      const result = await appwrite.databases.listDocuments("providerDirectory", queries);
      const search = String(filters.search || "").trim().toLowerCase();
      return listFrom(result)
        .map(toPublicProvider)
        .filter((provider) => {
          if (!search) return true;
          return [provider.name, provider.tagline, provider.description, ...(provider.capabilities || []), ...(provider.categories || [])]
            .join(" ")
            .toLowerCase()
            .includes(search);
        });
    },

    async getProviderBySlug(slug) {
      const result = await appwrite.databases.listDocuments("providerDirectory", [
        Query.equal("slug", slug),
        Query.equal("verificationStatus", "verified"),
        Query.limit(1),
      ]);
      const provider = listFrom(result)[0];
      return provider ? toPublicProvider(provider) : null;
    },

    async getMyProviderProfile() {
      const user = requireUser(await currentUser());
      const result = await appwrite.databases.listDocuments("providers", [
        Query.equal("ownerUserId", user.id),
        Query.limit(1),
      ]);
      const profile = listFrom(result)[0];
      if (!profile) return null;
      const directory = await appwrite.databases.listDocuments("providerDirectory", [
        Query.equal("providerUserId", user.id),
        Query.limit(1),
      ]);
      const published = listFrom(directory)[0];
      return {
        ...toPublicProvider(profile),
        verificationStatus: published?.verificationStatus || "pending",
        verifiedAt: published?.verifiedAt || null,
        publishedAt: published?.publishedAt || null,
      };
    },

    async submitProviderProfile(input) {
      const user = requireUser(await currentUser());
      const validation = validateProviderProfile(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const existing = await appwrite.databases.listDocuments("providers", [
        Query.equal("ownerUserId", user.id),
        Query.limit(1),
      ]);
      const record = listFrom(existing)[0];
      const data = {
        ...validation.value,
        ownerUserId: user.id,
        updatedAt: new Date().toISOString(),
      };
      if (record) {
        await appwrite.databases.updateDocument("providers", record.$id, data, { permissions: ownerPermissions(user.id) });
      } else {
        await appwrite.databases.createDocument("providers", { ...data, createdAt: new Date().toISOString() }, {
          permissions: ownerPermissions(user.id),
        });
      }
      return {
        ok: true,
        profile: { ...validation.value, verificationStatus: "pending" },
        status: "pending",
        message: "Profile saved privately. It will appear in the public directory only after a reviewer verifies it through the protected moderation function.",
      };
    },

    async createBuyerRequest(input) {
      const user = requireUser(await currentUser());
      const validation = validateBuyerSubmission(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      if (flags.MATCH_FUNCTION_ENABLED !== true) {
        return {
          ok: false,
          errors: [{
            field: "backend",
            code: "MATCHING_DISABLED",
            message: "Secure matching is not enabled. Your brief was not submitted and no provider received it. You can still preview matches in the local sandbox.",
          }],
        };
      }
      return requireFunction("MATCH_FUNCTION_ENABLED", "create_buyer_request", {
        brief: validation.value.brief,
        contact: validation.value.contact,
        consent: validation.value.consent,
      });
    },

    async previewMatches(input) {
      const validation = validateBuyerSubmission(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const providers = await this.listProviderDirectory();
      return { ok: true, ...matchProviders(validation.value.brief, providers) };
    },

    async listBuyerRequests() {
      const user = requireUser(await currentUser());
      const requests = listFrom(await appwrite.databases.listDocuments("buyerRequests", [
        Query.equal("ownerUserId", user.id),
        Query.orderDesc("createdAt"),
        Query.limit(100),
      ]));
      const matches = listFrom(await appwrite.databases.listDocuments("matches", [
        Query.equal("ownerUserId", user.id),
        Query.limit(100),
      ]));
      const intros = listFrom(await appwrite.databases.listDocuments("introRequests", [
        Query.equal("buyerUserId", user.id),
        Query.limit(100),
      ]));
      return requests.map((request) => ({
        ...request,
        matches: matches.filter((match) => match.requestId === request.$id),
        intros: intros.filter((intro) => intro.requestId === request.$id),
      }));
    },

    async listBuyerIntros() {
      const user = requireUser(await currentUser());
      return listFrom(await appwrite.databases.listDocuments("introRequests", [
        Query.equal("buyerUserId", user.id),
        Query.limit(100),
      ]));
    },

    async listProviderOpportunities() {
      const user = requireUser(await currentUser());
      const opportunities = listFrom(await appwrite.databases.listDocuments("providerOpportunities", [
        Query.equal("providerUserId", user.id),
        Query.orderDesc("createdAt"),
        Query.limit(100),
      ]));
      const shares = listFrom(await appwrite.databases.listDocuments("introShares", [
        Query.equal("providerUserId", user.id),
        Query.limit(100),
      ]));
      return opportunities.map((opportunity) => {
        const share = shares.find((item) => item.requestId === opportunity.requestId);
        return toProviderOpportunityView(
          { ...opportunity, id: opportunity.$id, brief: opportunity.brief },
          share ? { ...share, approvedAt: share.approvedAt } : null,
        );
      });
    },

    async expressInterest() {
      throw disabled(
        "FUNCTION_DISABLED",
        "Intro requests are disabled until the protected server-side function is verified. Nothing was saved.",
      );
    },

    async approveIntro() {
      throw disabled(
        "CONTACT_UNLOCK_DISABLED",
        "Contact sharing is disabled until the protected server-side unlock function is verified. Nothing was shared.",
      );
    },

    async declineIntro() {
      throw disabled("FUNCTION_DISABLED", "This action needs the protected server-side function. Nothing was saved.");
    },

    async requestPasswordRecovery({ email }) {
      await appwrite.account.createRecovery({
        email,
        url: `${config.siteUrl || "https://matchbrief-pilot.onrender.com"}/reset-password.html`,
      });
      return { ok: true, message: "If an account exists for that email, a recovery link will be sent. Email delivery depends on the Appwrite project configuration." };
    },

    async resetPassword({ userId, secret, password, passwordAgain }) {
      await appwrite.account.updateRecovery({ userId, secret, password, passwordAgain });
      return { ok: true };
    },

    async getMembership() {
      return membershipFor(requireUser(await currentUser()));
    },

    async requestPlanChange() {
      return {
        ok: false,
        code: "PAYMENTS_DISABLED",
        message: "Payments are disabled in this pilot. No subscription or charge was created.",
      };
    },

    async createAbuseReport(input) {
      const user = requireUser(await currentUser());
      const validation = validateAbuseReport(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      const report = await appwrite.databases.createDocument(
        "abuseReports",
        {
          reporterUserId: user.id,
          ...validation.value,
          status: "open",
          createdAt: new Date().toISOString(),
        },
        { permissions: readOnlyOwnerPermissions(user.id) },
      );
      return { ok: true, report };
    },

    async createContactMessage(input) {
      const validation = validateContactMessage(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      await appwrite.databases.createDocument("contactMessages", {
        ...validation.value,
        status: "new",
        createdAt: new Date().toISOString(),
      }, { permissions: [] });
      return { ok: true };
    },

    async getAdminData() {
      throw disabled("FUNCTION_DISABLED", "The admin console needs the protected moderation function. Nothing was loaded.");
    },

    async adminSetProviderStatus() {
      throw disabled("FUNCTION_DISABLED", "Moderation actions need the protected moderation function. Nothing was changed.");
    },

    async adminResolveAbuse() {
      throw disabled("FUNCTION_DISABLED", "Moderation actions need the protected moderation function. Nothing was changed.");
    },

    async exportMyData() {
      const user = requireUser(await currentUser());
      return {
        exportedAt: new Date().toISOString(),
        account: { id: user.id, email: user.email, name: user.name },
        requests: await this.listBuyerRequests(),
        opportunities: await this.listProviderOpportunities(),
      };
    },

    async deleteMyData() {
      const user = requireUser(await currentUser());
      const requests = listFrom(await appwrite.databases.listDocuments("buyerRequests", [
        Query.equal("ownerUserId", user.id),
        Query.limit(100),
      ]));
      for (const request of requests) {
        await appwrite.databases.deleteDocument("buyerRequests", request.$id);
      }
      return { ok: true, deletedRequests: requests.length, note: "Audit events are retained for integrity and are not deleted." };
    },

    collections,
  };
}
