/**
 * Secure OIDC authentication token interface for SSE requests.
 *
 * This module provides a testable, mockable interface for obtaining
 * OIDC tokens for council streaming requests. It never stores or
 * hardcodes tokens. All token retrieval is delegated to an injectable
 * provider function.
 *
 * Security rules:
 * - Never hardcode tokens in source code
 * - Never store secrets in frontend source
 * - Never expose credentials in logs
 * - Use mocks and local tests only
 * - Do not connect to a live Worker
 */

/**
 * Create an auth token provider that wraps an async token resolver.
 * @param {Function} resolver - async function that returns a token string or null
 * @returns {{ getToken: Function, clearToken: Function }}
 */
export function createAuthTokenProvider(resolver) {
  if (typeof resolver !== "function") {
    throw new TypeError("resolver must be a function");
  }

  let cachedToken = null;
  let cacheExpiry = 0;

  return {
    async getToken() {
      const now = Date.now();
      if (cachedToken && now < cacheExpiry) {
        return cachedToken;
      }
      try {
        const token = await resolver();
        if (typeof token === "string" && token.length > 0) {
          cachedToken = token;
          // Cache for 5 minutes (token lifetime minus safety margin)
          cacheExpiry = now + 5 * 60 * 1000;
          return cachedToken;
        }
        // Clear cache on empty/invalid token
        cachedToken = null;
        cacheExpiry = 0;
        return null;
      } catch {
        // Never expose error details that might contain credentials
        cachedToken = null;
        cacheExpiry = 0;
        return null;
      }
    },

    clearToken() {
      cachedToken = null;
      cacheExpiry = 0;
    },
  };
}

/**
 * Create a mock auth token provider for testing.
 * @param {string|null} token - The token to return, or null for no token
 * @returns {{ getToken: Function, clearToken: Function }}
 */
export function createMockAuthTokenProvider(token = null) {
  let currentToken = token;
  return {
    async getToken() {
      return currentToken;
    },
    clearToken() {
      currentToken = null;
    },
    setToken(newToken) {
      currentToken = newToken;
    },
  };
}

/**
 * Build authorization headers for an SSE request.
 * @param {string|null} token - The OIDC token, or null
 * @returns {Object} Headers object with Authorization if token present
 */
export function buildAuthHeaders(token) {
  const headers = {
    "content-type": "application/json",
  };
  if (typeof token === "string" && token.length > 0) {
    headers.authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Validate that a token looks like a JWT (three base64url segments).
 * Does not verify signature - that's the server's job.
 * @param {string} token
 * @returns {boolean}
 */
export function isValidJwtFormat(token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  // Each part should be non-empty base64url
  return parts.every((part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part));
}

/**
 * Redact a token for safe logging. Shows only first 8 and last 4 chars.
 * @param {string} token
 * @returns {string}
 */
export function redactToken(token) {
  if (typeof token !== "string" || token.length === 0) return "[no token]";
  if (token.length <= 12) return "[redacted]";
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}
