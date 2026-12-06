(() => {
  "use strict";

  const config = window.AICOUNCIL_AUTH_CONFIG;
  const nativePlugin =
    window.Capacitor &&
    window.Capacitor.Plugins &&
    window.Capacitor.Plugins.CouncilAuth;

  function isConfigured() {
    return Boolean(
      config &&
      config.enabled === true &&
      nativePlugin &&
      typeof nativePlugin.login === "function" &&
      typeof nativePlugin.getAccessToken === "function" &&
      typeof nativePlugin.getStatus === "function" &&
      typeof nativePlugin.logout === "function"
    );
  }

  function unavailableError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  async function callNative(method, args) {
    if (!isConfigured()) throw unavailableError("AUTH0_NOT_CONFIGURED");
    try {
      return await nativePlugin[method](args || {});
    } catch {
      throw unavailableError("AUTH0_" + method.toUpperCase() + "_FAILED");
    }
  }

  window.AICouncilAuth = Object.freeze({
    isConfigured,
    async getStatus() {
      if (!isConfigured()) return { configured: false, authenticated: false };
      const status = await callNative("getStatus");
      return {
        configured: status.configured === true,
        authenticated: status.authenticated === true
      };
    },
    async login() {
      return callNative("login");
    },
    async logout() {
      return callNative("logout");
    },
    async getAccessToken() {
      const result = await callNative("getAccessToken");
      if (
        !result ||
        typeof result.accessToken !== "string" ||
        result.accessToken.length < 16 ||
        result.accessToken.length > 16_384
      ) {
        throw unavailableError("AUTH0_TOKEN_UNAVAILABLE");
      }
      return result.accessToken;
    }
  });

  if (nativePlugin && typeof nativePlugin.addListener === "function") {
    Promise.resolve(nativePlugin.addListener("authStateChanged", () => {
      window.dispatchEvent(new Event("aicouncil-auth-state-changed"));
    })).catch(() => {});
  }

  window.dispatchEvent(new Event("aicouncil-auth-ready"));
})();
