/**
 * Neon Managed Auth client (Better Auth REST contract).
 *
 * The browser talks to the public Auth base URL with the session cookie. The
 * JWT used for the Neon Data API is kept in memory only: it is never written to
 * localStorage, never logged and never embedded in a page. No database URL,
 * Neon API key or service credential is present in browser code.
 *
 * Contract reference: Managed Better Auth endpoints
 *   POST /sign-up/email
 *   POST /sign-in/email
 *   GET  /get-session
 *   POST /sign-out
 *   POST /email-otp/send-verification-otp
 *   POST /email-otp/verify-email
 *   POST /forget-password/email-otp
 *   POST /email-otp/reset-password
 */

export class NeonAuthError extends Error {
  constructor(message, { status = 0, code = "", type = "auth_error" } = {}) {
    super(message);
    this.name = "NeonAuthError";
    this.status = status;
    this.code = code;
    this.type = type;
  }
}

export class NeonConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "NeonConfigurationError";
    this.code = "NOT_CONFIGURED";
  }
}

function trimUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function isHttpsUrl(value) {
  return /^https:\/\/[^\s]+$/i.test(value);
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function errorMessage(payload, fallback) {
  return (
    payload?.message ||
    payload?.error?.message ||
    payload?.error ||
    payload?.body?.message ||
    fallback
  );
}

export function isJwt(token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  return parts.length === 3 && parts.every((part) => part.length > 0);
}

function decodeJwtExpiry(token) {
  if (typeof token !== "string") return 0;
  const parts = token.split(".");
  if (parts.length < 2) return 0;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(globalThis.atob(padded));
    return Number.isFinite(payload.exp) ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function mapUser(user) {
  if (!user) return null;
  return {
    id: user.id || user.sub || "",
    email: user.email || "",
    name: user.name || user.displayName || "",
    emailVerified: user.emailVerified === true || user.email_verified === true,
  };
}

export function isNeonAuthConfigured(authUrl) {
  return isHttpsUrl(trimUrl(authUrl));
}

export function createNeonAuthClient({ authUrl, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const base = trimUrl(authUrl);
  if (!isNeonAuthConfigured(base)) {
    throw new NeonConfigurationError("NEON_AUTH_URL must be a public https URL.");
  }
  if (typeof fetchImpl !== "function") throw new NeonConfigurationError("A fetch implementation is required.");

  let accessToken = null;
  let accessTokenExpiresAt = 0;
  let anonymousAccessToken = null;
  let anonymousAccessTokenExpiresAt = 0;

  function rememberToken(token) {
    if (!isJwt(token)) return null;
    accessToken = token;
    accessTokenExpiresAt = decodeJwtExpiry(token);
    return token;
  }

  function tokenFrom(payload) {
    return payload?.session?.token || payload?.session?.access_token || payload?.access_token || payload?.token || null;
  }

  async function request(path, { method = "GET", body, token = null, credentials = "include", captureToken = true } = {}) {
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(`${base}${path}`, {
      method,
      credentials,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const payload = parseJson(text);
    // Match Neon's official @neon/auth adapter contract: it reads this
    // response header and attaches the JWT to session.token in memory.
    const neonJwt = captureToken ? response.headers?.get?.("set-auth-jwt") : null;
    if (neonJwt && payload?.session && typeof payload.session === "object") {
      payload.session = { ...payload.session, token: neonJwt };
    }
    if (!response.ok) {
      throw new NeonAuthError(errorMessage(payload, "The authentication request could not be completed."), {
        status: response.status,
        code: payload?.code || String(response.status),
      });
    }
    return payload;
  }

  async function getSession() {
    let payload;
    try {
      payload = await request("/get-session");
    } catch (error) {
      if (error instanceof NeonAuthError && error.status === 401) {
        accessToken = null;
        return null;
      }
      throw error;
    }
    if (!payload || (!payload.user && !payload.session)) {
      accessToken = null;
      return null;
    }
    const token = rememberToken(tokenFrom(payload));
    return {
      user: mapUser(payload.user),
      session: payload.session || null,
      accessToken: token,
    };
  }

  async function getAccessToken() {
    if (accessToken && (!accessTokenExpiresAt || accessTokenExpiresAt - 30_000 > now())) return accessToken;
    const session = await getSession();
    return session?.accessToken || null;
  }

  async function getAnonymousToken() {
    if (anonymousAccessToken && anonymousAccessTokenExpiresAt - 30_000 > now()) {
      return anonymousAccessToken;
    }
    const payload = await request("/token/anonymous", { credentials: "omit", captureToken: false });
    const token = isJwt(payload?.token) ? payload.token : null;
    if (!token) {
      throw new NeonAuthError("The public access token could not be obtained.", {
        status: 503,
        code: "ANONYMOUS_TOKEN_UNAVAILABLE",
      });
    }
    anonymousAccessToken = token;
    const jwtExpiry = decodeJwtExpiry(token);
    const advertisedExpiry = Number(payload?.expires_at);
    const advertisedExpiryMs = Number.isFinite(advertisedExpiry)
      ? (advertisedExpiry > 1_000_000_000_000 ? advertisedExpiry : advertisedExpiry * 1000)
      : 0;
    anonymousAccessTokenExpiresAt = jwtExpiry || advertisedExpiryMs || now() + 60_000;
    return anonymousAccessToken;
  }

  return {
    baseUrl: base,

    async signUp({ email, password, name }) {
      const payload = await request("/sign-up/email", {
        method: "POST",
        body: { email, password, name },
      });
      const token = rememberToken(tokenFrom(payload));
      const user = mapUser(payload?.user);
      return {
        ok: true,
        user,
        requiresVerification: !token && user?.emailVerified !== true,
        message: token
          ? "Account created."
          : "Account created. Enter the verification code sent to your email.",
      };
    },

    async signIn({ email, password }) {
      let payload;
      try {
        payload = await request("/sign-in/email", { method: "POST", body: { email, password } });
      } catch (error) {
        if (error instanceof NeonAuthError && (error.status === 403 || /verif/i.test(error.message))) {
          throw new NeonAuthError("Verify your email address before signing in.", {
            status: 403,
            code: "EMAIL_NOT_VERIFIED",
          });
        }
        throw error;
      }
      let token = rememberToken(tokenFrom(payload));
      if (!token) {
        const session = await getSession();
        token = session?.accessToken || null;
      }
      if (!token) {
        throw new NeonAuthError("Verify your email address before signing in.", {
          status: 403,
          code: "EMAIL_NOT_VERIFIED",
        });
      }
      return { ok: true, user: mapUser(payload?.user) || (await getSession())?.user || null };
    },

    async signOut() {
      try {
        await request("/sign-out", { method: "POST" });
      } catch (error) {
        if (!(error instanceof NeonAuthError) || (error.status !== 401 && error.status !== 403)) throw error;
      } finally {
        accessToken = null;
        accessTokenExpiresAt = 0;
      }
      return { ok: true };
    },

    getSession,
    getAccessToken,
    getAnonymousToken,

    async sendVerificationOtp({ email, type = "email-verification" }) {
      await request("/email-otp/send-verification-otp", { method: "POST", body: { email, type } });
      return { ok: true, message: "If the address needs verification, a code will be sent shortly." };
    },

    async verifyEmailOtp({ email, otp }) {
      const payload = await request("/email-otp/verify-email", { method: "POST", body: { email, otp } });
      const token = rememberToken(tokenFrom(payload));
      if (!token) await getSession();
      return { ok: true, user: mapUser(payload?.user) };
    },

    async requestPasswordResetOtp({ email }) {
      await request("/forget-password/email-otp", { method: "POST", body: { email } });
      return { ok: true, message: "If an account exists for that email, a reset code will be sent shortly." };
    },

    async resetPasswordOtp({ email, otp, password }) {
      await request("/email-otp/reset-password", { method: "POST", body: { email, otp, password } });
      accessToken = null;
      accessTokenExpiresAt = 0;
      return { ok: true };
    },
  };
}
