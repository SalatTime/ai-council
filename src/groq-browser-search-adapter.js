import { sanitizePublicSearchQuery } from "./public-search-query.js";

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const MODEL_ID = "openai/gpt-oss-20b";
const MAX_RESPONSE_CHARS = 20_000;

function unknownError(message) {
  const error = new Error(message);
  error.dispatchState = "unknown";
  return error;
}

function extractSources(message) {
  if (!Array.isArray(message?.annotations)) return [];
  const sources = [];
  for (const annotation of message.annotations) {
    const citation = annotation?.url_citation;
    if (
      annotation?.type !== "url_citation" ||
      !citation ||
      typeof citation.url !== "string" ||
      !citation.url.startsWith("https://")
    ) continue;
    const source = {
      url: citation.url.slice(0, 2048),
      title: typeof citation.title === "string"
        ? citation.title.slice(0, 240)
        : citation.url.slice(0, 240),
    };
    if (!sources.some((item) => item.url === source.url)) sources.push(source);
    if (sources.length >= 10) break;
  }
  return sources;
}

/**
 * Groq's GPT-OSS browser-search adapter.
 * Only a minimized PUBLIC_SEARCH_QUERY is sent to the built-in browser tool.
 * Groq's inference is contractually excluded from training; browser search is
 * powered by Exa, whose default query-data use is covered by the project's
 * narrowly scoped emergency public-query exception.
 */
export function createGroqBrowserSearchAdapter(fetchImpl = fetch) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  return Object.freeze({
    async complete({
      apiKey,
      authMode,
      modelId,
      prompt,
      role,
      dataClassification,
      maxOutputTokens,
      signal,
    }) {
      const query = sanitizePublicSearchQuery(prompt);
      if (
        authMode !== "api_key" ||
        typeof apiKey !== "string" || apiKey.length < 8 ||
        modelId !== MODEL_ID ||
        role !== "search" ||
        dataClassification !== "PUBLIC_SEARCH_QUERY" ||
        query === null ||
        !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 1 || maxOutputTokens > 512
      ) {
        throw unknownError("GROQ_BROWSER_SEARCH_INPUT_OR_POLICY_MISMATCH");
      }

      let response;
      try {
        response = await fetchImpl(ENDPOINT, {
          method: "POST",
          headers: {
            authorization: "Bearer " + apiKey,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: MODEL_ID,
            messages: [
              {
                role: "system",
                content: "Search the public web for the supplied query only. Prefer primary and authoritative sources, compare dates, and distinguish verified facts from uncertainty. Return a concise Arabic research brief with inline citations. Do not infer private user details or invent sources.",
              },
              { role: "user", content: query },
            ],
            tools: [{ type: "browser_search" }],
            tool_choice: "required",
            citation_options: "enabled",
            reasoning_effort: "low",
            temperature: 0.1,
            top_p: 0.4,
            max_completion_tokens: maxOutputTokens,
            stream: false,
          }),
          signal,
        });
      } catch {
        throw unknownError("GROQ_BROWSER_SEARCH_REQUEST_OUTCOME_UNKNOWN");
      }

      if (!response || !response.ok) {
        throw unknownError("GROQ_BROWSER_SEARCH_HTTP_OUTCOME_UNKNOWN");
      }

      let payload;
      try {
        payload = await response.json();
      } catch {
        throw unknownError("GROQ_BROWSER_SEARCH_RESPONSE_INVALID");
      }

      const message = payload?.choices?.[0]?.message;
      const text = message?.content;
      const inputTokens = payload?.usage?.prompt_tokens;
      const outputTokens = payload?.usage?.completion_tokens;
      if (
        typeof text !== "string" || text.length === 0 ||
        text.length > MAX_RESPONSE_CHARS ||
        !Number.isSafeInteger(inputTokens) || inputTokens <= 0 ||
        !Number.isSafeInteger(outputTokens) || outputTokens < 0
      ) {
        throw unknownError("GROQ_BROWSER_SEARCH_USAGE_OR_CONTENT_UNVERIFIED");
      }

      return {
        text,
        modelId: MODEL_ID,
        usage: { inputTokens, outputTokens },
        sources: extractSources(message),
      };
    },
  });
}
