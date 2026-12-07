/**
 * Secure OIDC authentication token interface for the AI Council frontend.
 *
 * This module provides a testable, mockable interface for obtaining
 * OIDC tokens for council streaming requests. It never stores or
 * hardcodes tokens. All token retrieval is delegated to an injectable
 * provider function.
 *
 * Usage:
 *   // In production, inject a real provider:
 *   window.aiCouncilAuthTokenProvider = createAuthTokenProvider(async () => {
 *     // Fetch token from Capacitor native plugin or OIDC flow
 *     return await window.Capacitor?.Plugins?.OidcAuth?.getToken();
 *   });
 *
 *   // In tests, use a mock:
 *   window.aiCouncilAuthTokenProvider = createMockAuthTokenProvider("test-token");
 *
 * Security rules:
 * - Never hardcode tokens in source code
 * - Never store secrets in frontend source
 * - Never expose credentials in logs
 * - Use mocks and local tests only
 * - Do not connect to a live Worker
 */

(function () {
  "use strict";

  function createAuthTokenProvider(resolver) {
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
            cacheExpiry = now + 5 * 60 * 1000;
            return cachedToken;
          }
          cachedToken = null;
          cacheExpiry = 0;
          return null;
        } catch {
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

  function createMockAuthTokenProvider(token) {
    let currentToken = token || null;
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

  function buildAuthHeaders(token) {
    const headers = {
      "content-type": "application/json",
    };
    if (typeof token === "string" && token.length > 0) {
      headers.authorization = "Bearer " + token;
    }
    return headers;
  }

  function isValidJwtFormat(token) {
    if (typeof token !== "string") return false;
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    return parts.every((part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part));
  }

  function redactToken(token) {
    if (typeof token !== "string" || token.length === 0) return "[no token]";
    if (token.length <= 12) return "[redacted]";
    return token.slice(0, 8) + "..." + token.slice(-4);
  }

  // Expose globally for browser and test access
  window.createAuthTokenProvider = createAuthTokenProvider;
  window.createMockAuthTokenProvider = createMockAuthTokenProvider;
  window.buildAuthHeaders = buildAuthHeaders;
  window.isValidJwtFormat = isValidJwtFormat;
  window.redactToken = redactToken;
})();
