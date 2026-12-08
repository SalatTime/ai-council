/**
 * Neon-backed MatchBrief repository.
 *
 * Authentication is Neon Managed Auth. Data access is the Neon Data API
 * (PostgREST-compatible) and every write goes through a SECURITY DEFINER RPC
 * that re-checks `auth.user_id()`. This adapter never falls back to demo data:
 * if Neon is configured and unavailable, calls fail closed with a visible
 * BACKEND_UNAVAILABLE error.
 */
import { createNeonAuthClient, NeonAuthError } from "./neon-auth.js";
import { createNeonDataClient, NeonDataError } from "./neon-data.js";
import { matchProviders, toPublicProvider } from "./matching.js";
import {
  isValidEmail,
  validateAbuseReport,
  validateBuyerSubmission,
  validateContactMessage,
  validatePassword,
  validateProviderProfile,
} from "./validation.js";
import { PLANS } from "./schemas.js";

const PAYMENTS_DISABLED_MESSAGE =
  "Payments are disabled in this pilot. No card was requested, no charge was made and no subscription started.";

function appError(code, message, field = "backend") {
  return { ok: false, errors: [{ field, code, message }] };
}

function isAppCode(message) {
  return typeof message === "string" && /^[A-Z][A-Z0-9_]{2,40}$/.test(message);
}

export function mapNeonError(error) {
  if (error instanceof NeonAuthError) {
    if (error.code === "EMAIL_NOT_VERIFIED" || error.status === 403) {
      return {
        ok: false,
        requiresVerification: true,
        errors: [{ field: "otp", code: "EMAIL_NOT_VERIFIED", message: "Verify your email address before signing in." }],
      };
    }
    if (error.status === 401) return appError("AUTH_REQUIRED", "Sign in to continue.", "auth");
    if (error.status === 0) return appError("BACKEND_UNAVAILABLE", "The authentication service could not be reached. Nothing was saved.", "auth");
    return appError(error.code || "AUTH_ERROR", error.message || "The authentication request could not be completed.", "auth");
  }
  if (error instanceof NeonDataError) {
    if (error.code === "INVALID_QUERY") {
      return appError("INVALID_QUERY", "The request was rejected before it was sent.");
    }
    if (error.code === "AUTH_REQUIRED" || error.status === 401) return appError("AUTH_REQUIRED", "Sign in to continue.", "auth");
    if (error.code === "BACKEND_UNAVAILABLE" || error.status === 0) {
      return appError("BACKEND_UNAVAILABLE", "The MatchBrief backend is unavailable. Nothing was saved. Please try again later.");
    }
    if (error.code === "42501" || error.status === 403) {
      if (isAppCode(error.message)) return appError(error.message, error.details || error.message);
      return appError("FORBIDDEN", "This action is not available to your account.");
    }
    if (error.code === "23505") {
      return appError("CONFLICT", "A record with these details already exists.");
    }
    if (isAppCode(error.message)) {
      return appError(error.message, error.details || error.message);
    }
    return appError(error.code || "BACKEND_ERROR", error.details || error.message || "The action could not be completed.");
  }
  return appError("UNEXPECTED", error?.message || "The action could not be completed.");
}

export function createNeonStore({ config, fetchImpl = globalThis.fetch, auth = null, data = null } = {}) {
  const neon = config?.neon || {};
  const authClient = auth || createNeonAuthClient({ authUrl: neon.authUrl, fetchImpl });
  const dataClient =
    data ||
    createNeonDataClient({
      dataApiUrl: neon.dataApiUrl,
      fetchImpl,
      getToken: () => authClient.getAccessToken(),
      getAnonymousToken: () => authClient.getAnonymousToken(),
    });

  // True only once the Data API has answered a request in this page session.
  // A guest session never reaches the Data API, so it stays false and the
  // banner cannot claim the database is connected.
  let databaseContacted = false;

  async function currentProfile() {
    const profile = await dataClient.rpc("current_profile");
    databaseContacted = true;
    return profile;
  }

  async function ensureProfile(role, displayName) {
    return dataClient.rpc("upsert_profile", { p_role: role, p_display_name: displayName || "" });
  }

  function sessionFrom(user, profile) {
    return {
      id: user.id,
      email: user.email,
      name: user.name || profile?.displayName || "",
      role: profile?.role || "buyer",
      labels: profile?.isAdmin ? ["admin"] : [],
      emailVerified: user.emailVerified === true,
      needsProfile: Boolean(profile?.needsProfile),
      demo: false,
    };
  }

  async function getSession() {
    let session;
    try {
      session = await authClient.getSession();
    } catch (error) {
      if (error instanceof NeonAuthError && error.status === 401) return null;
      throw error;
    }
    if (!session?.user) return null;
    let profile = null;
    try {
      profile = await currentProfile();
    } catch (error) {
      if (error instanceof NeonDataError && (error.status === 401 || error.code === "AUTH_REQUIRED")) return null;
      throw error;
    }
    return sessionFrom(session.user, profile);
  }

  async function publicRpc(name, args) {
    let result;
    try {
      result = await dataClient.rpc(name, args, { auth: false });
    } catch (error) {
      if (error instanceof NeonDataError && (error.status === 401 || error.status === 403)) {
        result = await dataClient.rpc(name, args);
      } else {
        throw error;
      }
    }
    databaseContacted = true;
    return result;
  }

  return {
    mode: "neon",

    hasDatabaseContact() {
      return databaseContacted;
    },

    async getSession() {
      return getSession();
    },

    async signUp({ email, password, name, role = "buyer" }) {
      const errors = [];
      if (!isValidEmail(email)) errors.push({ field: "email", code: "invalid_email", message: "Enter a valid email address." });
      if (!String(name || "").trim() || String(name).trim().length > 80) {
        errors.push({ field: "name", code: "length", message: "Enter your name (80 characters or fewer)." });
      }
      if (!["buyer", "provider", "both"].includes(role)) {
        errors.push({ field: "role", code: "invalid_choice", message: "Choose an account type." });
      }
      errors.push(...validatePassword(password));
      if (errors.length) return { ok: false, errors };

      try {
        const result = await authClient.signUp({ email, password, name });
        if (result.requiresVerification) {
          return {
            ok: true,
            requiresVerification: true,
            email,
            role,
            name,
            user: result.user,
            message: "Account created. Enter the verification code sent to your email.",
          };
        }
        try {
          await ensureProfile(role, name);
        } catch {
          return {
            ok: true,
            user: result.user,
            needsProfile: true,
            message: "Account created. Sign in to finish setting up your MatchBrief profile.",
          };
        }
        return { ok: true, user: await getSession() };
      } catch (error) {
        if (error instanceof NeonAuthError && /exist|already/i.test(error.message)) {
          return { ok: false, errors: [{ field: "email", code: "exists", message: "An account with this email already exists." }] };
        }
        return mapNeonError(error);
      }
    },

    async signIn({ email, password }) {
      try {
        await authClient.signIn({ email, password });
        let session = await getSession();
        if (session?.needsProfile) {
          try {
            await ensureProfile("buyer", session.name);
            session = await getSession();
          } catch {
            // The account is valid; the profile can be completed after sign-in.
          }
        }
        return { ok: true, user: session };
      } catch (error) {
        const mapped = mapNeonError(error);
        if (mapped.requiresVerification) return { ...mapped, email };
        return mapped;
      }
    },

    async signOut() {
      try {
        await authClient.signOut();
      } catch (error) {
        if (!(error instanceof NeonAuthError) || (error.status !== 401 && error.status !== 403)) throw error;
      }
      return { ok: true };
    },

    async verifyEmail({ email, otp, role = null, name = "" }) {
      try {
        await authClient.verifyEmailOtp({ email, otp });
        if (role) {
          await ensureProfile(role, name);
        } else {
          const profile = await currentProfile();
          if (profile?.needsProfile) await ensureProfile("buyer", name);
        }
        return { ok: true, user: await getSession() };
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async resendVerification({ email }) {
      try {
        await authClient.sendVerificationOtp({ email, type: "email-verification" });
        return { ok: true, message: "If the address needs verification, a code will be sent shortly." };
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async startDemoSession() {
      return {
        ok: false,
        errors: [{ field: "mode", code: "demo_disabled", message: "The demo sandbox is only available when no backend is configured." }],
      };
    },

    async enableDemoAdmin() {
      return { ok: false, code: "DEMO_DISABLED", message: "Demo admin is only available in the local sandbox." };
    },

    async listProviderDirectory(filters = {}) {
      try {
        const result = await publicRpc("public_provider_directory", {
          p_search: filters.search || null,
          p_category: filters.category || null,
          p_region: filters.region || null,
          p_language: filters.language || null,
          p_coverage: filters.coverage || null,
          p_availability: filters.availability || null,
        });
        return (Array.isArray(result) ? result : []).map(toPublicProvider);
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async getProviderBySlug(slug) {
      try {
        const result = await publicRpc("public_provider_by_slug", { p_slug: slug });
        return result ? toPublicProvider(result) : null;
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async getMyProviderProfile() {
      try {
        return await dataClient.rpc("provider_profile");
      } catch (error) {
        const mapped = mapNeonError(error);
        if (mapped.errors?.[0]?.code === "AUTH_REQUIRED") return null;
        throw mapped;
      }
    },

    async submitProviderProfile(input) {
      const validation = validateProviderProfile(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      try {
        return await dataClient.rpc("submit_provider_profile", { p_profile: validation.value });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async createBuyerRequest(input) {
      const validation = validateBuyerSubmission(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      try {
        return await dataClient.rpc("create_buyer_request", {
          p_brief: validation.value.brief,
          p_contact: validation.value.contact,
          p_consent: validation.value.consent,
        });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async previewMatches(input) {
      const validation = validateBuyerSubmission(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      try {
        const providers = await this.listProviderDirectory();
        return { ok: true, ...matchProviders(validation.value.brief, providers) };
      } catch (error) {
        return error?.errors ? error : mapNeonError(error);
      }
    },

    async listBuyerRequests() {
      try {
        return await dataClient.rpc("buyer_requests");
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async listBuyerIntros() {
      try {
        return await dataClient.rpc("buyer_intros");
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async listProviderOpportunities() {
      try {
        return await dataClient.rpc("provider_opportunities_feed");
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async expressInterest(opportunityId) {
      try {
        return await dataClient.rpc("express_interest", { p_opportunity_id: opportunityId });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async approveIntro(introRequestId) {
      try {
        return await dataClient.rpc("approve_intro", { p_intro_id: introRequestId });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async declineIntro(introRequestId) {
      try {
        return await dataClient.rpc("decline_intro", { p_intro_id: introRequestId });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async requestPasswordRecovery({ email }) {
      if (!isValidEmail(email)) {
        return { ok: false, errors: [{ field: "email", code: "invalid_email", message: "Enter a valid email address." }] };
      }
      try {
        return await authClient.requestPasswordResetOtp({ email });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async resetPassword({ email, otp, password }) {
      const errors = validatePassword(password);
      if (!isValidEmail(email)) errors.push({ field: "email", code: "invalid_email", message: "Enter a valid email address." });
      if (!String(otp || "").trim()) errors.push({ field: "otp", code: "required", message: "Enter the code from your email." });
      if (errors.length) return { ok: false, errors };
      try {
        await authClient.resetPasswordOtp({ email, otp, password });
        return { ok: true };
      } catch (error) {
        const mapped = mapNeonError(error);
        return { ok: false, ...mapped };
      }
    },

    async getMembership() {
      try {
        const membership = await dataClient.rpc("provider_membership");
        const plan = PLANS.find((item) => item.id === (membership?.planId || "free")) || PLANS[0];
        return { ...membership, plan };
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async requestPlanChange() {
      return { ok: false, code: "PAYMENTS_DISABLED", message: PAYMENTS_DISABLED_MESSAGE };
    },

    async createAbuseReport(input) {
      const validation = validateAbuseReport(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      try {
        return await dataClient.rpc("submit_abuse_report", {
          p_target_type: validation.value.targetType,
          p_target_id: validation.value.targetId,
          p_reason: validation.value.reason,
          p_details: validation.value.details,
          p_reporter_email: validation.value.reporterEmail || "",
        });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async createContactMessage(input) {
      const validation = validateContactMessage(input);
      if (!validation.ok) return { ok: false, errors: validation.errors };
      try {
        return await dataClient.rpc(
          "submit_contact_message",
          {
            p_name: validation.value.name,
            p_email: validation.value.email,
            p_topic: validation.value.topic,
            p_message: validation.value.message,
          },
          { auth: false },
        );
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async getAdminData() {
      try {
        const [dashboard, contactMessages] = await Promise.all([
          dataClient.rpc("admin_dashboard"),
          dataClient.rpc("admin_contact_messages"),
        ]);
        return { ...dashboard, contactMessages: Array.isArray(contactMessages) ? contactMessages : [] };
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async adminResolveContactMessage(messageId, status) {
      try {
        return await dataClient.rpc("admin_resolve_contact_message", {
          p_message_id: messageId,
          p_status: status,
        });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async adminSetProviderStatus(providerId, status) {
      try {
        return await dataClient.rpc("admin_set_provider_status", { p_provider_id: providerId, p_status: status });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async adminResolveAbuse(reportId, status) {
      try {
        return await dataClient.rpc("admin_resolve_abuse", { p_report_id: reportId, p_status: status });
      } catch (error) {
        return mapNeonError(error);
      }
    },

    async exportMyData() {
      try {
        return await dataClient.rpc("export_my_data");
      } catch (error) {
        throw mapNeonError(error);
      }
    },

    async deleteMyData() {
      try {
        return await dataClient.rpc("delete_my_data");
      } catch (error) {
        return mapNeonError(error);
      }
    },

    audit() {
      // Audit events are written by the database RPCs, not by the browser.
    },
  };
}
