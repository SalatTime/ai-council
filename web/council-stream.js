(() => {
  "use strict";

  const config = window.AICOUNCIL_API_CONFIG;
  const STAGES = ["analysis", "critique", "alternative", "answer"];
  const MAX_PROMPT_CHARS = 4_000;
  const MAX_FRAME_BYTES = 32 * 1024;
  const MAX_STREAM_BYTES = 128 * 1024;
  const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
  const MAX_IDLE_TIMEOUT_MS = 120_000;

  class CouncilStreamError extends Error {
    constructor(code, status = 0) {
      super(code);
      this.name = "CouncilStreamError";
      this.code = code;
      this.status = status;
    }
  }

  function configuredBaseUrl() {
    if (!config || config.enabled !== true || typeof config.baseUrl !== "string") {
      throw new CouncilStreamError("COUNCIL_API_DISABLED");
    }
    let base;
    try {
      base = new URL(config.baseUrl);
    } catch {
      throw new CouncilStreamError("COUNCIL_API_CONFIGURATION_INVALID");
    }
    if (
      base.protocol !== "https:" ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.pathname !== "/"
    ) {
      throw new CouncilStreamError("COUNCIL_API_CONFIGURATION_INVALID");
    }
    return base.origin;
  }

  function getAuthProvider() {
    const auth = window.AICouncilAuth;
    if (!auth || typeof auth.getAccessToken !== "function") {
      throw new CouncilStreamError("AUTH_NOT_CONFIGURED");
    }
    return auth;
  }

  function readWithIdleTimeout(reader, timeoutMs) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new CouncilStreamError("COUNCIL_STREAM_IDLE_TIMEOUT"));
      }, timeoutMs);
    });
    return Promise.race([reader.read(), timeout]).finally(() => clearTimeout(timer));
  }

  function parseFrame(frame) {
    let eventName = "message";
    const dataLines = [];
    for (const line of frame.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const separator = line.indexOf(":");
      const field = separator < 0 ? line : line.slice(0, separator);
      let value = separator < 0 ? "" : line.slice(separator + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value;
      else if (field === "data") dataLines.push(value);
    }
    if (dataLines.length === 0) return null;
    let data;
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      throw new CouncilStreamError("SSE_INVALID_JSON");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new CouncilStreamError("SSE_INVALID_EVENT");
    }
    return { event: eventName, data };
  }

  function validateAndNotify(event, state, onEvent, requireSearch) {
    if (!event) return null;
    const { event: name, data } = event;

    if (name === "session") {
      if (
        state.sessionStarted ||
        state.expectedStage !== 0 ||
        data.status !== "started" ||
        data.stageCount !== STAGES.length ||
        (requireSearch && data.searchRequired !== true)
      ) {
        throw new CouncilStreamError("SSE_INVALID_SESSION_EVENT");
      }
      state.sessionStarted = true;
      state.searchRequired = requireSearch;
    } else if (name === "search") {
      if (!requireSearch) throw new CouncilStreamError("SSE_UNEXPECTED_SEARCH_EVENT");
      if (!state.sessionStarted || state.terminal || state.expectedStage !== 0) {
        throw new CouncilStreamError("SSE_SEARCH_OUT_OF_SEQUENCE");
      }
      if (data.status === "started") {
        if (state.searchStarted || state.searchCompleted) {
          throw new CouncilStreamError("SSE_SEARCH_OUT_OF_SEQUENCE");
        }
        state.searchStarted = true;
      } else if (data.status === "completed") {
        if (
          !state.searchStarted ||
          state.searchCompleted ||
          !Array.isArray(data.results) ||
          data.results.length > 5 ||
          data.resultCount !== data.results.length ||
          data.creditsConsumed !== 1
        ) {
          throw new CouncilStreamError("SSE_INVALID_SEARCH_EVENT");
        }
        for (const item of data.results) {
          if (
            !item ||
            typeof item.title !== "string" || item.title.length > 240 ||
            typeof item.url !== "string" || item.url.length > 2_048 ||
            typeof item.snippet !== "string" || item.snippet.length > 900
          ) {
            throw new CouncilStreamError("SSE_INVALID_SEARCH_RESULT");
          }
          let sourceUrl;
          try { sourceUrl = new URL(item.url); } catch {
            throw new CouncilStreamError("SSE_INVALID_SEARCH_RESULT");
          }
          if (!["https:", "http:"].includes(sourceUrl.protocol) || sourceUrl.username || sourceUrl.password) {
            throw new CouncilStreamError("SSE_INVALID_SEARCH_RESULT");
          }
        }
        state.searchCompleted = true;
      } else {
        throw new CouncilStreamError("SSE_INVALID_SEARCH_STATUS");
      }
    } else if (name === "stage") {
      if (!state.sessionStarted || state.terminal) {
        throw new CouncilStreamError("SSE_STAGE_OUT_OF_SEQUENCE");
      }
      if (state.searchRequired && !state.searchCompleted) {
        throw new CouncilStreamError("SSE_STAGE_BEFORE_SEARCH");
      }
      const expectedId = STAGES[state.expectedStage];
      if (data.id !== expectedId) throw new CouncilStreamError("SSE_STAGE_OUT_OF_SEQUENCE");
      if (data.status === "started") {
        if (state.activeStage !== null) throw new CouncilStreamError("SSE_STAGE_OUT_OF_SEQUENCE");
        state.activeStage = expectedId;
      } else if (data.status === "completed") {
        if (state.activeStage !== expectedId || typeof data.answer !== "string" || data.answer.length > 5_000) {
          throw new CouncilStreamError("SSE_STAGE_OUT_OF_SEQUENCE");
        }
        state.activeStage = null;
        state.expectedStage += 1;
      } else {
        throw new CouncilStreamError("SSE_INVALID_STAGE_STATUS");
      }
    } else if (name === "done") {
      if (
        !state.sessionStarted ||
        (state.searchRequired && !state.searchCompleted) ||
        state.activeStage !== null ||
        state.expectedStage !== STAGES.length ||
        typeof data.answer !== "string" ||
        data.answer.length > 5_000 ||
        !Array.isArray(data.stages) ||
        data.stages.length !== STAGES.length
      ) {
        throw new CouncilStreamError("SSE_PREMATURE_COMPLETION");
      }
      state.terminal = "done";
    } else if (name === "error") {
      if (!state.sessionStarted || state.terminal) {
        throw new CouncilStreamError("SSE_INVALID_ERROR_EVENT");
      }
      state.terminal = "error";
    } else {
      throw new CouncilStreamError("SSE_UNKNOWN_EVENT");
    }

    if (typeof onEvent === "function") onEvent(name, data);
    if (name === "error") {
      throw new CouncilStreamError(
        typeof data.code === "string" ? data.code : "COUNCIL_STREAM_FAILED"
      );
    }
    return name === "done" ? data : null;
  }

  async function streamCouncil(options = {}, requireSearch = false) {
    const prompt = typeof options.prompt === "string" ? options.prompt.trim() : "";
    if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
      throw new CouncilStreamError("INVALID_PROMPT");
    }
    if (options.confirmedPublic !== true) {
      throw new CouncilStreamError("PUBLIC_CONFIRMATION_REQUIRED");
    }
    const idleTimeoutMs = options.idleTimeoutMs === undefined
      ? DEFAULT_IDLE_TIMEOUT_MS
      : options.idleTimeoutMs;
    if (
      !Number.isSafeInteger(idleTimeoutMs) ||
      idleTimeoutMs < 1 ||
      idleTimeoutMs > MAX_IDLE_TIMEOUT_MS
    ) {
      throw new CouncilStreamError("INVALID_IDLE_TIMEOUT");
    }

    const baseUrl = configuredBaseUrl();
    const auth = getAuthProvider();
    const token = await auth.getAccessToken();
    if (typeof token !== "string" || token.trim().length < 16 || token.length > 16_384) {
      throw new CouncilStreamError("AUTH_TOKEN_UNAVAILABLE");
    }

    const fetchImpl = typeof options.fetchImpl === "function" ? options.fetchImpl : window.fetch;
    if (typeof fetchImpl !== "function") throw new CouncilStreamError("FETCH_UNAVAILABLE");

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    // Aborting only stops local reading. The server may already have dispatched
    // a provider request that cannot be recalled or refunded.
    const abortFromCaller = () => {
      if (controller) controller.abort();
    };
    if (options.signal) {
      if (options.signal.aborted) throw new CouncilStreamError("CANCELLED");
      options.signal.addEventListener("abort", abortFromCaller, { once: true });
    }

    const requestOptions = {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify({
        prompt,
        dataClassification: "PUBLIC"
      }),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      ...(controller ? { signal: controller.signal } : {})
    };

    let reader = null;
    let streamComplete = false;
    try {
      let response;
      try {
        if (requireSearch) {
          response = await fetchImpl(baseUrl + "/v1/research/stream", requestOptions);
        } else {
          response = await fetchImpl(baseUrl + "/v1/council/stream", requestOptions);
        }
      } catch (error) {
        if (options.signal && options.signal.aborted) throw new CouncilStreamError("CANCELLED");
        throw new CouncilStreamError("COUNCIL_NETWORK_UNAVAILABLE");
      }

      if (!response || !response.ok) {
        let serverCode = "";
        if (response && typeof response.clone === "function") {
          try {
            const payload = await response.clone().json();
            if (typeof payload?.error === "string") serverCode = payload.error;
          } catch {
            // Keep a stable generic HTTP error if the response is not JSON.
          }
        }
        throw new CouncilStreamError(
          serverCode ||
          (response && response.status === 401 ? "AUTH_REQUIRED" :
          response && response.status === 403 ? "ACCESS_DENIED" :
          response && response.status === 503 ? "COUNCIL_NOT_READY" :
          "COUNCIL_HTTP_ERROR"),
          response ? response.status : 0
        );
      }
      if (!/text\/event-stream/i.test(response.headers.get("content-type") || "")) {
        throw new CouncilStreamError("COUNCIL_INVALID_CONTENT_TYPE", response.status);
      }
      if (!response.body || typeof response.body.getReader !== "function") {
        throw new CouncilStreamError("STREAMING_NOT_SUPPORTED");
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const encoder = new TextEncoder();
      const state = {
        sessionStarted: false,
        searchRequired: false,
        searchStarted: false,
        searchCompleted: false,
        expectedStage: 0,
        activeStage: null,
        terminal: null
      };
      let lineBuffer = "";
      let frameLines = [];
      let pendingCarriageReturn = false;
      let totalBytes = 0;
      let doneData = null;

      function finishLine() {
        if (lineBuffer.length === 0) {
          const frame = frameLines.join("\n");
          frameLines = [];
          const result = validateAndNotify(parseFrame(frame), state, options.onEvent, requireSearch);
          if (result) doneData = result;
          return;
        }

        frameLines.push(lineBuffer);
        lineBuffer = "";
        if (encoder.encode(frameLines.join("\n")).byteLength > MAX_FRAME_BYTES) {
          throw new CouncilStreamError("SSE_FRAME_TOO_LARGE");
        }
      }

      function consumeText(text) {
        for (const character of text) {
          if (pendingCarriageReturn) {
            pendingCarriageReturn = false;
            if (character === "\n") continue;
          }

          if (character === "\r") {
            finishLine();
            pendingCarriageReturn = true;
          } else if (character === "\n") {
            finishLine();
          } else {
            lineBuffer += character;
          }
        }

        const unfinishedFrame = frameLines.join("\n") +
          (lineBuffer && frameLines.length > 0 ? "\n" : "") +
          lineBuffer;
        if (encoder.encode(unfinishedFrame).byteLength > MAX_FRAME_BYTES) {
          throw new CouncilStreamError("SSE_FRAME_TOO_LARGE");
        }
      }

      while (true) {
        if (options.signal && options.signal.aborted) throw new CouncilStreamError("CANCELLED");
        let item;
        try {
          item = await readWithIdleTimeout(reader, idleTimeoutMs);
        } catch (error) {
          if (options.signal && options.signal.aborted) throw new CouncilStreamError("CANCELLED");
          if (error instanceof CouncilStreamError) throw error;
          throw new CouncilStreamError("COUNCIL_STREAM_INTERRUPTED");
        }
        if (item.done) break;
        if (!(item.value instanceof Uint8Array)) throw new CouncilStreamError("SSE_INVALID_CHUNK");

        totalBytes += item.value.byteLength;
        if (totalBytes > MAX_STREAM_BYTES) throw new CouncilStreamError("SSE_STREAM_TOO_LARGE");
        let decoded;
        try {
          decoded = decoder.decode(item.value, { stream: true });
        } catch {
          throw new CouncilStreamError("SSE_INVALID_UTF8");
        }
        consumeText(decoded);
      }

      try {
        consumeText(decoder.decode());
      } catch (error) {
        if (error instanceof CouncilStreamError) throw error;
        throw new CouncilStreamError("SSE_INVALID_UTF8");
      }

      if (state.terminal !== "done" || !doneData) {
        throw new CouncilStreamError("COUNCIL_STREAM_INCOMPLETE");
      }
      streamComplete = true;
      return doneData;
    } finally {
      if (options.signal) options.signal.removeEventListener("abort", abortFromCaller);
      if (reader && !streamComplete) {
        try { await reader.cancel(); } catch { /* Preserve the original stream error. */ }
      }
    }
  }

  window.AICouncilStream = Object.freeze({
    isConfigured() {
      try {
        configuredBaseUrl();
        return true;
      } catch {
        return false;
      }
    },
    isAvailable() {
      if (!this.isConfigured()) return false;
      return Boolean(
        window.AICouncilAuth &&
        typeof window.AICouncilAuth.isConfigured === "function" &&
        window.AICouncilAuth.isConfigured() === true &&
        typeof window.AICouncilAuth.isAuthenticated === "function" &&
        window.AICouncilAuth.isAuthenticated() === true &&
        typeof window.AICouncilAuth.getAccessToken === "function"
      );
    },
    run: (options) => streamCouncil(options, false),
    runResearch: (options) => streamCouncil(options, true),
    CouncilStreamError
  });
})();
