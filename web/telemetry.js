(() => {
  "use strict";

  const config = window.AICOUNCIL_POSTHOG_CONFIG;
  const EU_INGESTION_HOST = "https://eu.i.posthog.com";
  const SESSION_ID_KEY = "ai-council-telemetry-session-v1";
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

  if (!config || typeof config !== "object") {
    if (window.console && typeof window.console.error === "function") {
      window.console.error("PostHog configuration is missing; telemetry remains disabled.");
    }
    installNoopTelemetry();
    return;
  }

  if (config.enabled !== true) {
    installNoopTelemetry();
    return;
  }

  if (
    typeof config.projectToken !== "string" ||
    !/^phc_[A-Za-z0-9]+$/.test(config.projectToken) ||
    config.apiHost !== EU_INGESTION_HOST
  ) {
    if (config.buildMode !== "production" && window.console && typeof window.console.error === "function") {
      window.console.error("PostHog configuration is incomplete or outside the approved EU host; telemetry remains disabled.");
    }
    installNoopTelemetry();
    return;
  }

  const endpoint = EU_INGESTION_HOST + "/i/v0/e/";
  let memorySessionId = "";

  function createSessionId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }

    const bytes = new Uint8Array(16);
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" +
      hex.slice(16, 20) + "-" + hex.slice(20);
  }

  function getSessionId() {
    try {
      const existing = window.sessionStorage.getItem(SESSION_ID_KEY);
      if (typeof existing === "string" && existing.length >= 16 && existing.length <= 64) {
        return existing;
      }
      const created = createSessionId();
      window.sessionStorage.setItem(SESSION_ID_KEY, created);
      return created;
    } catch {
      if (!memorySessionId) memorySessionId = createSessionId();
      return memorySessionId;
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

  function capture(eventName, suppliedProperties) {
    if (!Object.prototype.hasOwnProperty.call(EVENT_PROPERTIES, eventName)) return false;
    if (typeof window.fetch !== "function") return false;

    const payload = {
      api_key: config.projectToken,
      distinct_id: getSessionId(),
      event: eventName,
      properties: Object.assign(
        {
          "$process_person_profile": false,
          app_version: "0.6.0",
          app_platform: "capacitor"
        },
        safeProperties(eventName, suppliedProperties)
      )
    };

    try {
      const request = window.fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        credentials: "omit",
        cache: "no-store",
        keepalive: true,
        referrerPolicy: "no-referrer"
      });
      if (request && typeof request.catch === "function") request.catch(() => {});
      return true;
    } catch {
      return false;
    }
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
