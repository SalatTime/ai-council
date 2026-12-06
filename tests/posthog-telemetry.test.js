import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const telemetrySource = await readFile(new URL("../web/telemetry.js", import.meta.url), "utf8");

function createHarness(config, options = {}) {
  const calls = [];
  const listeners = {};
  const sessionValues = new Map();
  const localValues = options.localValues || new Map();
  const fetchResponse = options.fetchResponse || {};

  const window = {
    AICOUNCIL_POSTHOG_CONFIG: config,
    crypto: {
      getRandomValues(bytes) {
        for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 17 + 11) & 0xff;
        return bytes;
      }
    },
    sessionStorage: {
      getItem(key) { return sessionValues.get(key) || null; },
      setItem(key, value) { sessionValues.set(key, value); }
    },
    localStorage: {
      getItem(key) { return localValues.get(key) || null; },
      setItem(key, value) { localValues.set(key, value); },
      removeItem(key) { localValues.delete(key); }
    },
    fetch(url, requestOptions) {
      calls.push({ url, options: JSON.parse(JSON.stringify(requestOptions)) });
      if (options.fetchImpl) return options.fetchImpl(url, requestOptions);
      const requestPayload = JSON.parse(requestOptions.body);
      const eventUuid = requestPayload.batch[0].uuid;
      return Promise.resolve({
        ok: fetchResponse.ok ?? true,
        status: fetchResponse.status ?? 200,
        async json() {
          return {
            results: {
              [eventUuid]: {
                result: fetchResponse.result || "ok",
                ...(fetchResponse.details ? { details: fetchResponse.details } : {})
              }
            }
          };
        }
      });
    },
    addEventListener(name, callback) {
      listeners[name] = callback;
    }
  };

  if (options.noLocalStorage) {
    window.localStorage = {
      getItem() { throw new Error("storage disabled"); },
      setItem() { throw new Error("storage disabled"); },
      removeItem() { throw new Error("storage disabled"); }
    };
  }

  vm.runInNewContext(telemetrySource, {
    window,
    Object,
    Array,
    Set,
    Uint8Array,
    Math,
    JSON,
    Date,
    Promise
  });
  return { window, calls, listeners, localValues };
}

const validConfig = {
  enabled: true,
  projectToken: "phc_testpublictoken123456789",
  apiHost: "https://eu.i.posthog.com",
  buildMode: "debug"
};

test("telemetry stays disabled and makes no network request by default", () => {
  const { window, calls } = createHarness({ enabled: false });
  assert.equal(window.AICouncilTelemetry.enabled, false);
  assert.equal(window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(calls.length, 0);
});

test("uses Capture v1, an anonymous session ID, UUIDv7, and EU ingestion", async () => {
  const { window, calls } = createHarness(validConfig);

  assert.equal(window.AICouncilTelemetry.capture("screen opened", { screen: "home" }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://eu.i.posthog.com/i/v1/analytics/events");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.headers.Authorization, "Bearer phc_testpublictoken123456789");
  assert.equal(calls[0].options.headers["PostHog-Sdk-Info"], "ai-council-capacitor/0.6.0");
  assert.match(calls[0].options.headers["PostHog-Request-Id"], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(calls[0].options.headers["PostHog-Attempt"], "1");
  assert.match(calls[0].options.headers["PostHog-Request-Timestamp"], /^\d{4}-\d{2}-\d{2}T/);

  const payload = JSON.parse(calls[0].options.body);
  assert.equal(typeof payload.created_at, "string");
  assert.equal(payload.batch.length, 1);
  const event = payload.batch[0];
  assert.equal(event.event, "screen opened");
  assert.match(event.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(event.options.process_person_profile, false);
  assert.equal(event.properties.screen, "home");
  assert.equal(event.properties.app_version, "0.6.0");
  assert.equal(event.properties.app_platform, "capacitor");
  assert.equal(event.properties.$geoip_disable, true);
  assert.equal(Object.prototype.hasOwnProperty.call(event.properties, "$process_person_profile"), false);
});

test("unapproved events and arbitrary properties are discarded", () => {
  const { window, calls } = createHarness(validConfig);

  assert.equal(window.AICouncilTelemetry.capture("model prompt sent", { prompt: "private prompt" }), false);
  assert.equal(window.AICouncilTelemetry.capture("screen opened", {
    screen: "home",
    prompt: "private prompt",
    output: "private model output",
    email: "private@example.com",
    apiKey: "secret-value"
  }), true);

  const payload = JSON.parse(calls[0].options.body);
  const properties = payload.batch[0].properties;
  assert.deepEqual(
    Object.keys(properties).sort(),
    ["$geoip_disable", "app_platform", "app_version", "screen"].sort()
  );
  assert.equal(properties.$geoip_disable, true);
  assert.equal(JSON.stringify(payload).includes("private prompt"), false);
  assert.equal(JSON.stringify(payload).includes("private model output"), false);
  assert.equal(JSON.stringify(payload).includes("private@example.com"), false);
  assert.equal(JSON.stringify(payload).includes("secret-value"), false);
});

test("error telemetry sends only a fixed error category and source, never details", async () => {
  const { listeners, calls } = createHarness(validConfig);

  listeners.error({ error: { name: "TypeError", message: "contains private user text", stack: "private stack" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  listeners.unhandledrejection({ reason: { name: "CustomFailure", message: "private rejection" } });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls.length, 2);
  const first = JSON.parse(calls[0].options.body).batch[0];
  const second = JSON.parse(calls[1].options.body).batch[0];
  assert.deepEqual(JSON.parse(JSON.stringify(first.properties)), {
    app_version: "0.6.0",
    app_platform: "capacitor",
    $geoip_disable: true,
    source: "window_error",
    error_type: "TypeError"
  });
  assert.equal(second.properties.error_type, "OtherError");
  assert.equal(second.properties.source, "unhandled_rejection");
  assert.equal(JSON.stringify(calls).includes("contains private user text"), false);
  assert.equal(JSON.stringify(calls).includes("private stack"), false);
  assert.equal(JSON.stringify(calls).includes("private rejection"), false);
});

test("bounded in-memory queue sends accepted events sequentially", async () => {
  let releaseFirst;
  let activeRequests = 0;
  let maxActiveRequests = 0;

  function successResponse(requestOptions) {
    const eventUuid = JSON.parse(requestOptions.body).batch[0].uuid;
    return {
      ok: true,
      status: 200,
      async json() {
        return { results: { [eventUuid]: { result: "ok" } } };
      }
    };
  }

  const harness = createHarness(validConfig, {
    fetchImpl: (_url, requestOptions) => {
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      const result = harness.calls.length === 1
        ? new Promise((resolve) => {
            releaseFirst = () => resolve(successResponse(requestOptions));
          })
        : Promise.resolve(successResponse(requestOptions));
      return result.finally(() => {
        activeRequests -= 1;
      });
    }
  });

  assert.equal(harness.window.AICouncilTelemetry.capture("app opened"), true);
  assert.equal(harness.window.AICouncilTelemetry.capture("screen opened", { screen: "home" }), true);
  assert.equal(harness.window.AICouncilTelemetry.capture("theme changed", { theme: "dark" }), true);
  assert.equal(harness.calls.length, 1, "only the first request starts immediately");
  assert.equal(typeof releaseFirst, "function");

  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.calls.length, 3);
  assert.equal(maxActiveRequests, 1, "requests must never overlap");
  const events = harness.calls.map((call) => JSON.parse(call.options.body).batch[0].event);
  assert.deepEqual(events, ["app opened", "screen opened", "theme changed"]);
});

test("a quota drop blocks all further events for the rest of the billing month", async () => {
  const localValues = new Map();
  const harness = createHarness(validConfig, {
    localValues,
    fetchResponse: { result: "drop", details: "events_over_quota" }
  });

  assert.equal(harness.window.AICouncilTelemetry.capture("app opened"), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.window.AICouncilTelemetry.capture("screen opened", { screen: "home" }), false);
  assert.equal(harness.calls.length, 1);

  const month = new Date().toISOString().slice(0, 7);
  assert.equal(localValues.get("ai-council-posthog-quota-month-v1"), month);

  const relaunched = createHarness(validConfig, { localValues });
  assert.equal(relaunched.window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(relaunched.calls.length, 0);
});

test("HTTP 402 also persists a monthly quota lock without retrying", async () => {
  const localValues = new Map();
  const harness = createHarness(validConfig, {
    localValues,
    fetchResponse: { ok: false, status: 402 }
  });

  assert.equal(harness.window.AICouncilTelemetry.capture("app opened"), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(harness.calls.length, 1);
  assert.equal(localValues.get("ai-council-posthog-quota-month-v1"), new Date().toISOString().slice(0, 7));
});

test("an ambiguous network failure persists a monthly lock and never replays after relaunch", async () => {
  const localValues = new Map();
  const harness = createHarness(validConfig, {
    localValues,
    fetchImpl: async () => {
      throw new Error("network disconnected after dispatch");
    }
  });

  assert.equal(harness.window.AICouncilTelemetry.capture("app opened"), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.calls.length, 1);
  assert.equal(localValues.get("ai-council-posthog-quota-month-v1"), new Date().toISOString().slice(0, 7));

  const relaunched = createHarness(validConfig, { localValues });
  assert.equal(relaunched.window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(relaunched.calls.length, 0);
});

test("a non-EU config or unavailable persistent storage fails closed", () => {
  const wrongRegion = createHarness({
    ...validConfig,
    apiHost: "https://us.i.posthog.com"
  });
  assert.equal(wrongRegion.window.AICouncilTelemetry.enabled, false);
  assert.equal(wrongRegion.window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(wrongRegion.calls.length, 0);

  const noStorage = createHarness(validConfig, { noLocalStorage: true });
  assert.equal(noStorage.window.AICouncilTelemetry.enabled, false);
  assert.equal(noStorage.window.AICouncilTelemetry.capture("app opened"), false);
  assert.equal(noStorage.calls.length, 0);
});
