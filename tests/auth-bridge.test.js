import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../web/auth-bridge.js", import.meta.url), "utf8");

function createBridge({ enabled, plugin } = {}) {
  const events = [];
  const window = {
    AICOUNCIL_AUTH_CONFIG: { enabled: enabled === true },
    Capacitor: plugin ? { Plugins: { CouncilAuth: plugin } } : { Plugins: {} },
    dispatchEvent(event) {
      events.push(event.type);
      return true;
    },
    Event
  };
  vm.runInNewContext(source, { window, Object, Promise, Event, Error });
  return { auth: window.AICouncilAuth, events };
}

test("Auth0 is unavailable when the default build config is disabled", async () => {
  const { auth } = createBridge({ enabled: false, plugin: {
    async getAccessToken() {
      throw new Error("must not be reached");
    }
  } });
  assert.equal(auth.isConfigured(), false);
  assert.equal(auth.isAuthenticated(), false);
  const disabledStatus = await auth.getStatus();
  assert.equal(disabledStatus.configured, false);
  assert.equal(disabledStatus.authenticated, false);
  await assert.rejects(auth.getAccessToken(), (error) => error.code === "AUTH0_NOT_CONFIGURED");
});

test("Auth0 bridge checks the native plugin and never persists the access token in web storage", async () => {
  let reads = 0;
  let returnedToken = "native-access-token-value-123456";
  const plugin = {
    async getStatus() {
      return { configured: true, authenticated: true };
    },
    async getAccessToken() {
      reads += 1;
      return { accessToken: returnedToken };
    },
    async login() {
      return { authenticated: true };
    },
    async logout() {
      return { authenticated: false, localCredentialsCleared: true };
    },
    async addListener() {
      return { remove: async () => {} };
    }
  };
  const { auth, events } = createBridge({ enabled: true, plugin });

  assert.equal(auth.isConfigured(), true);
  assert.equal(auth.isAuthenticated(), false);
  const status = await auth.getStatus();
  assert.equal(status.configured, true);
  assert.equal(status.authenticated, true);
  assert.equal(auth.isAuthenticated(), true);

  const token = await auth.getAccessToken();
  assert.equal(token, returnedToken);
  assert.equal(reads, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(auth, "accessToken"), false);
  assert.deepEqual(events, ["aicouncil-auth-ready"]);

  await auth.logout();
  assert.equal(auth.isAuthenticated(), false);
  assert.equal(events.at(-1), "aicouncil-auth-state-changed");
  returnedToken = "";
  await assert.rejects(auth.getAccessToken(), (error) => error.code === "AUTH0_TOKEN_UNAVAILABLE");
});

test("Auth0 native failures retain a stable safe error code", async () => {
  const plugin = {
    async getStatus() {
      return { configured: true, authenticated: false };
    },
    async getAccessToken() {
      throw new Error("AUTH0_LOGIN_REQUIRED");
    },
    async login() {
      throw new Error("AUTH0_LOGIN_FAILED");
    },
    async logout() {
      throw new Error("private provider diagnostic");
    }
  };
  const { auth } = createBridge({ enabled: true, plugin });
  await assert.rejects(auth.getAccessToken(), (error) => error.code === "AUTH0_LOGIN_REQUIRED");
  await assert.rejects(auth.login(), (error) => error.code === "AUTH0_LOGIN_FAILED");
  await assert.rejects(auth.logout(), (error) => error.code === "AUTH0_LOGOUT_FAILED");
});
