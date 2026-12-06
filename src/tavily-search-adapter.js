const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const MAX_QUERY_CHARS = 400;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RESULTS = 5;
const MAX_TITLE_CHARS = 240;
const MAX_SNIPPET_CHARS = 900;
const DEFAULT_TIMEOUT_MS = 12_000;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

async function readJsonLimited(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    throw fail("WEB_SEARCH_INVALID_RESPONSE");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      if (!(item.value instanceof Uint8Array)) throw fail("WEB_SEARCH_INVALID_RESPONSE");
      size += item.value.byteLength;
      if (size > maxBytes) {
        try { await reader.cancel(); } catch { /* Keep the size error. */ }
        throw fail("WEB_SEARCH_RESPONSE_TOO_LARGE");
      }
      chunks.push(item.value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* Reader may already be released. */ }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw fail("WEB_SEARCH_INVALID_RESPONSE");
  }
}

function safeResult(result) {
  if (!result || typeof result !== "object") return null;
  if (typeof result.url !== "string" || result.url.length > 2_048) return null;
  let url;
  try { url = new URL(result.url); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  const title = typeof result.title === "string" ? result.title.slice(0, MAX_TITLE_CHARS) : "";
  const snippet = typeof result.content === "string"
    ? result.content.slice(0, MAX_SNIPPET_CHARS)
    : "";
  if (!title || !snippet) return null;
  const publishedAt = typeof result.published_date === "string" &&
    Number.isFinite(Date.parse(result.published_date))
    ? new Date(result.published_date).toISOString()
    : null;
  return { title, url: url.toString(), snippet, publishedAt };
}

/**
 * Creates a Tavily basic-search adapter. No retries, no fallback, and the
 * server-side API key never leaves this closure or appears in an error.
 */
export function createTavilySearchAdapter({
  apiKey,
  ledger,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
}) {
  if (typeof apiKey !== "string" || apiKey.trim().length < 16 || apiKey.length > 512) {
    throw new TypeError("A server-side Tavily API key is required.");
  }
  if (!ledger || typeof ledger.reserveBasicSearch !== "function" ||
      typeof ledger.markDispatchStarted !== "function" ||
      typeof ledger.markCompleted !== "function" ||
      typeof ledger.markUnknown !== "function") {
    throw new TypeError("A fail-closed web search ledger is required.");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new TypeError("Invalid Tavily request timeout.");
  }

  return async function searchWeb(query, { signal } = {}) {
    const normalized = typeof query === "string" ? query.trim() : "";
    if (!normalized || normalized.length > MAX_QUERY_CHARS) throw fail("WEB_SEARCH_INVALID_QUERY");

    // Reserve the free credit before any external request. Unknown account
    // usage or a missing monthly verification row prevents dispatch.
    let attempt;
    try {
      attempt = await ledger.reserveBasicSearch({ now: now() });
      await ledger.markDispatchStarted(attempt.attemptId, { now: now() });
    } catch (error) {
      if (error && (error.code === "WEB_SEARCH_QUOTA_UNVERIFIED" ||
          error.code === "WEB_SEARCH_LEDGER_FAILED" ||
          error.code === "WEB_SEARCH_ATTEMPT_STATE_INVALID")) {
        throw error;
      }
      throw fail("WEB_SEARCH_LEDGER_FAILED");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abortFromCaller = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", abortFromCaller, { once: true });
    }

    try {
      const response = await fetchImpl(TAVILY_SEARCH_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "accept": "application/json",
          "authorization": "Bearer " + apiKey,
        },
        body: JSON.stringify({
          query: normalized,
          topic: "general",
          search_depth: "basic",
          max_results: MAX_RESULTS,
          include_answer: false,
          include_raw_content: false,
        }),
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response || !response.ok) throw fail("WEB_SEARCH_PROVIDER_REJECTED");
      const payload = await readJsonLimited(response, MAX_RESPONSE_BYTES);
      if (!payload || !Array.isArray(payload.results)) throw fail("WEB_SEARCH_INVALID_RESPONSE");
      const results = payload.results.slice(0, MAX_RESULTS).map(safeResult).filter(Boolean);
      await ledger.markCompleted(attempt.attemptId, { now: now(), resultCount: results.length });
      return { attemptId: attempt.attemptId, results, creditsConsumed: 1 };
    } catch (error) {
      try {
        await ledger.markUnknown(attempt.attemptId, {
          now: now(),
          code: error?.code || "WEB_SEARCH_OUTCOME_UNKNOWN",
        });
      } catch {
        // The credit remains consumed in the D1 quota row. Never retry.
      }
      const wrapped = fail("WEB_SEARCH_OUTCOME_UNKNOWN");
      wrapped.retry = false;
      throw wrapped;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", abortFromCaller);
    }
  };
}
