(() => {
  "use strict";

  const config = window.AICOUNCIL_AUTH_CONFIG;
  const nativePlugin =
    window.Capacitor &&
    window.Capacitor.Plugins &&
    window.Capacitor.Plugins.CouncilAuth;

  let authenticated = false;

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
    } catch (error) {
      const nativeCode = error && typeof error.message === "string" ? error.message : "";
      const code = /^AUTH0_[A-Z0-9_]+$/.test(nativeCode)
        ? nativeCode
        : "AUTH0_" + method.toUpperCase() + "_FAILED";
      throw unavailableError(code);
    }
  }

  window.AICouncilAuth = Object.freeze({
    isConfigured,
    isAuthenticated() {
      return authenticated;
    },
    async getStatus() {
      if (!isConfigured()) {
        authenticated = false;
        return { configured: false, authenticated: false };
      }
      const status = await callNative("getStatus");
      authenticated = status.configured === true && status.authenticated === true;
      return {
        configured: status.configured === true,
        authenticated
      };
    },
    async login() {
      await callNative("login");
      authenticated = true;
      window.dispatchEvent(new Event("aicouncil-auth-state-changed"));
      return { authenticated: true };
    },
    async logout() {
      const result = await callNative("logout");
      authenticated = false;
      window.dispatchEvent(new Event("aicouncil-auth-state-changed"));
      return result;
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
    Promise.resolve(nativePlugin.addListener("authStateChanged", async () => {
      try {
        const status = await nativePlugin.getStatus();
        authenticated = status.configured === true && status.authenticated === true;
      } catch {
        authenticated = false;
      }
      window.dispatchEvent(new Event("aicouncil-auth-state-changed"));
    })).catch(() => {});
  }

  window.dispatchEvent(new Event("aicouncil-auth-ready"));
})();
