import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const telemetrySource = await readFile(new URL("../web/telemetry.js", import.meta.url), "utf8");

function createHarness(config) {
  const calls = [];
  const listeners = {};
  const values = new Map();
  const window = {
    AICOUNCIL_POSTHOG_CONFIG: config,
    console: { error() {} },
    crypto: { randomUUID: () => "anon-session-uuid-00000001" },
    sessionStorage: {
      getItem(key) { return values.get(key) || null; },
      setItem(key, value) { values.set(key, value); }
    },
    fetch(url, options) {
      calls.push({ url, options: JSON.parse(JSON.stringify(options)) });
      return Promise.resolve({ ok: true, status: 200 });
    },
    addEventListener(name, callback) {
      listeners[name] = callback;
    }
  };

  vm.runInNewContext(telemetrySource, { window, Object, Array, Set, Uint8Array, Math, JSON });
  return { window, calls, listeners };
}

test("telemetry stays disabled and makes no network request by default", () => {
  const { window, calls } = createHarness({ enabled: false });
  assert.equal(window.AICouncilTelemetry.enabled, false);
  assert.equal(window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(calls.length, 0);
});

test("only named events reach the EU ingestion endpoint", () => {
  const { window, calls } = createHarness({
    enabled: true,
    projectToken: "phc_test_public_token_123456789",
    apiHost: "https://eu.i.posthog.com",
    buildMode: "debug"
  });

  assert.equal(window.AICouncilTelemetry.capture("screen opened", { screen: "home" }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://eu.i.posthog.com/i/v0/e/");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.credentials, "omit");

  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.api_key, "phc_test_public_token_123456789");
  assert.equal(payload.event, "screen opened");
  assert.equal(payload.distinct_id, "anon-session-uuid-00000001");
  assert.equal(payload.properties.screen, "home");
  assert.equal(payload.properties["$process_person_profile"], false);
  assert.equal(payload.properties.app_version, "0.6.0");
});

test("unapproved events and arbitrary properties are discarded", () => {
  const { window, calls } = createHarness({
    enabled: true,
    projectToken: "phc_test_public_token_123456789",
    apiHost: "https://eu.i.posthog.com",
    buildMode: "debug"
  });

  assert.equal(window.AICouncilTelemetry.capture("model prompt sent", { prompt: "private prompt" }), false);
  assert.equal(window.AICouncilTelemetry.capture("screen opened", {
    screen: "home",
    prompt: "private prompt",
    output: "private model output",
    email: "private@example.com",
    apiKey: "secret-value"
  }), true);

  const payload = JSON.parse(calls[0].options.body);
  assert.deepEqual(Object.keys(payload.properties).sort(), [
    "$process_person_profile",
    "app_platform",
    "app_version",
    "screen"
  ].sort());
  assert.equal(JSON.stringify(payload).includes("private prompt"), false);
  assert.equal(JSON.stringify(payload).includes("private model output"), false);
  assert.equal(JSON.stringify(payload).includes("private@example.com"), false);
  assert.equal(JSON.stringify(payload).includes("secret-value"), false);
});

test("error telemetry sends only a fixed error category and source, never details", () => {
  const { listeners, calls } = createHarness({
    enabled: true,
    projectToken: "phc_test_public_token_123456789",
    apiHost: "https://eu.i.posthog.com",
    buildMode: "debug"
  });

  listeners.error({ error: { name: "TypeError", message: "contains private user text", stack: "private stack" } });
  listeners.unhandledrejection({ reason: { name: "CustomFailure", message: "private rejection" } });

  assert.equal(calls.length, 2);
  const first = JSON.parse(calls[0].options.body);
  const second = JSON.parse(calls[1].options.body);
  assert.deepEqual(JSON.parse(JSON.stringify(first.properties)), {
    "$process_person_profile": false,
    app_version: "0.6.0",
    app_platform: "capacitor",
    source: "window_error",
    error_type: "TypeError"
  });
  assert.equal(second.properties.error_type, "OtherError");
  assert.equal(second.properties.source, "unhandled_rejection");
  assert.equal(JSON.stringify(calls).includes("contains private user text"), false);
  assert.equal(JSON.stringify(calls).includes("private stack"), false);
  assert.equal(JSON.stringify(calls).includes("private rejection"), false);
});

test("an invalid or non-EU configuration fails closed", () => {
  const { window, calls } = createHarness({
    enabled: true,
    projectToken: "phc_test_public_token_123456789",
    apiHost: "https://us.i.posthog.com",
    buildMode: "production"
  });

  assert.equal(window.AICouncilTelemetry.enabled, false);
  assert.equal(window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(calls.length, 0);
});
