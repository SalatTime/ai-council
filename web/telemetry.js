(() => {
  "use strict";

  const config = window.AICOUNCIL_POSTHOG_CONFIG;
  const EU_INGESTION_HOST = "https://eu.i.posthog.com";
  const ENDPOINT = EU_INGESTION_HOST + "/i/v1/analytics/events";
  const SESSION_ID_KEY = "ai-council-telemetry-session-v1";
  const QUOTA_LOCK_KEY = "ai-council-posthog-quota-month-v1";
  const SCREENS = new Set(["home", "council", "engines", "quota", "activity", "settings"]);
  const THEMES = new Set(["dark", "light"]);
  const ERROR_TYPES = new Set([
    "Error",
    "TypeError",
    "ReferenceError",
    "SyntaxError",
    "RangeError",
    "URIError",
    "PromiseRejection",
    "OtherError"
  ]);
  const EVENT_PROPERTIES = Object.freeze({
    "app opened": [],
    "screen opened": ["screen"],
    "draft saved locally": [],
    "draft cleared locally": [],
    "theme changed": ["theme"],
    "client error observed": ["source", "error_type"]
  });

  function installNoopTelemetry() {
    window.AICouncilTelemetry = Object.freeze({
      enabled: false,
      capture() {
        return false;
      }
    });
  }

  if (!config || typeof config !== "object" || config.enabled !== true) {
    installNoopTelemetry();
    return;
  }

  if (
    typeof config.projectToken !== "string" ||
    !/^phc_[A-Za-z0-9]+$/.test(config.projectToken) ||
    config.apiHost !== EU_INGESTION_HOST ||
    typeof window.fetch !== "function" ||
    !window.crypto ||
    typeof window.crypto.getRandomValues !== "function"
  ) {
    installNoopTelemetry();
    return;
  }

  // The quota lock must survive an app restart. If persistent storage is
  // unavailable, analytics stays disabled rather than risking repeated sends.
  try {
    const storageProbe = QUOTA_LOCK_KEY + "-probe";
    window.localStorage.setItem(storageProbe, "1");
    window.localStorage.removeItem(storageProbe);
  } catch {
    installNoopTelemetry();
    return;
  }

  let memorySessionId = "";
  let telemetryBlocked = false;
  let requestInFlight = false;
  const pendingEvents = [];
  const MAX_PENDING_EVENTS = 16;

  function bytesToUuid(bytes) {
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" +
      hex.slice(16, 20) + "-" + hex.slice(20);
  }

  function randomUuidV4() {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return bytesToUuid(bytes);
  }

  function randomUuidV7(timestampMs) {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[0] = Math.floor(timestampMs / 0x10000000000) & 0xff;
    bytes[1] = Math.floor(timestampMs / 0x100000000) & 0xff;
    bytes[2] = Math.floor(timestampMs / 0x1000000) & 0xff;
    bytes[3] = Math.floor(timestampMs / 0x10000) & 0xff;
    bytes[4] = Math.floor(timestampMs / 0x100) & 0xff;
    bytes[5] = timestampMs & 0xff;
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return bytesToUuid(bytes);
  }

  function getSessionId() {
    if (memorySessionId) return memorySessionId;
    try {
      const existing = window.sessionStorage.getItem(SESSION_ID_KEY);
      if (
        typeof existing === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)
      ) {
        memorySessionId = existing;
        return existing;
      }
    } catch {
      // A fresh anonymous ID can still be used for this page lifetime.
    }
    memorySessionId = randomUuidV4();
    try {
      window.sessionStorage.setItem(SESSION_ID_KEY, memorySessionId);
    } catch {
      // Keep the random ID in memory only.
    }
    return memorySessionId;
  }

  function currentBillingMonth() {
    return new Date().toISOString().slice(0, 7);
  }

  function quotaLockedForCurrentMonth() {
    try {
      const storedMonth = window.localStorage.getItem(QUOTA_LOCK_KEY);
      if (!storedMonth) return false;
      if (storedMonth === currentBillingMonth()) return true;
      window.localStorage.removeItem(QUOTA_LOCK_KEY);
      return false;
    } catch {
      telemetryBlocked = true;
      pendingEvents.length = 0;
      return true;
    }
  }

  function disableForCurrentMonth() {
    telemetryBlocked = true;
    pendingEvents.length = 0;
    try {
      window.localStorage.setItem(QUOTA_LOCK_KEY, currentBillingMonth());
    } catch {
      // The in-memory lock still prevents further sends in this app session.
    }
  }

  function safeProperties(eventName, supplied) {
    const allowed = EVENT_PROPERTIES[eventName];
    const input = supplied && typeof supplied === "object" ? supplied : {};
    const output = {};
    for (const key of allowed) {
      const value = input[key];
      if (key === "screen" && SCREENS.has(value)) output.screen = value;
      if (key === "theme" && THEMES.has(value)) output.theme = value;
      if (key === "source" && (value === "window_error" || value === "unhandled_rejection")) {
        output.source = value;
      }
      if (key === "error_type" && ERROR_TYPES.has(value)) output.error_type = value;
    }
    return output;
  }

  function sendNextEvent() {
    if (requestInFlight || telemetryBlocked || pendingEvents.length === 0) return;
    if (quotaLockedForCurrentMonth()) {
      pendingEvents.length = 0;
      return;
    }

    const queued = pendingEvents.shift();
    if (!queued) return;

    const sessionId = getSessionId();
    if (!sessionId) {
      disableForCurrentMonth();
      return;
    }

    const timestampMs = Date.now();
    const timestamp = new Date(timestampMs).toISOString();
    const eventUuid = randomUuidV7(timestampMs);
    const payload = {
      created_at: timestamp,
      batch: [{
        event: queued.eventName,
        uuid: eventUuid,
        distinct_id: sessionId,
        timestamp,
        options: { process_person_profile: false },
        properties: Object.assign(
          {
            app_version: "0.6.0",
            app_platform: "capacitor",
            $geoip_disable: true
          },
          queued.properties
        )
      }]
    };

    requestInFlight = true;
    try {
      const request = window.fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + config.projectToken,
          "Content-Type": "application/json",
          "PostHog-Sdk-Info": "ai-council-capacitor/0.6.0",
          "PostHog-Request-Id": randomUuidV4(),
          "PostHog-Attempt": "1",
          "PostHog-Request-Timestamp": timestamp
        },
        body: JSON.stringify(payload),
        credentials: "omit",
        cache: "no-store",
        keepalive: true,
        referrerPolicy: "no-referrer"
      });

      Promise.resolve(request)
        .then(async (response) => {
          if (!response || response.status === 402 || !response.ok) {
            disableForCurrentMonth();
            return;
          }

          let body;
          try {
            body = await response.json();
          } catch {
            disableForCurrentMonth();
            return;
          }

          const results = body && body.results && typeof body.results === "object"
            ? body.results
            : null;
          const eventResult = results && results[eventUuid];
          if (
            !results ||
            Object.keys(results).length !== 1 ||
            !eventResult ||
            (eventResult.result !== "ok" && eventResult.result !== "warning")
          ) {
            disableForCurrentMonth();
          }
        })
        .catch(() => {
          // A network failure after dispatch is ambiguous: persistently stop.
          disableForCurrentMonth();
        })
        .finally(() => {
          requestInFlight = false;
          if (!telemetryBlocked) sendNextEvent();
        });
    } catch {
      requestInFlight = false;
      disableForCurrentMonth();
    }
  }

  function capture(eventName, suppliedProperties) {
    if (!Object.prototype.hasOwnProperty.call(EVENT_PROPERTIES, eventName)) return false;
    if (telemetryBlocked || quotaLockedForCurrentMonth()) return false;
    if (pendingEvents.length >= MAX_PENDING_EVENTS) return false;

    pendingEvents.push({
      eventName,
      properties: safeProperties(eventName, suppliedProperties)
    });
    sendNextEvent();
    return true;
  }

  function classifyError(error) {
    const candidate = error && typeof error.name === "string" ? error.name : "OtherError";
    return ERROR_TYPES.has(candidate) ? candidate : "OtherError";
  }

  window.AICouncilTelemetry = Object.freeze({
    enabled: true,
    capture
  });

  if (typeof window.addEventListener === "function") {
    window.addEventListener("error", (event) => {
      capture("client error observed", {
        source: "window_error",
        error_type: classifyError(event && event.error)
      });
    });

    window.addEventListener("unhandledrejection", (event) => {
      capture("client error observed", {
        source: "unhandled_rejection",
        error_type: classifyError(event && event.reason)
      });
    });
  }
})();
