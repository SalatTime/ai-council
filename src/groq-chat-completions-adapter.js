import { sanitizePublicSearchQuery } from "./public-search-query.js";

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const MODEL_ID = "openai/gpt-oss-20b";
const MAX_RESPONSE_CHARS = 20_000;
const MAX_REASONING_PROMPT_CHARS = 12_000;
const REASONING_ROLES = new Set(["analysis", "critique", "alternative", "answer"]);

const SYSTEM_PROMPTS = Object.freeze({
  analysis: "Act as an independent council analyst. Analyze the user's question, identify relevant facts, assumptions, uncertainties, risks, and what evidence would change the conclusion. Answer in Arabic.",
  critique: "Act as a skeptical council reviewer. Challenge assumptions, identify omissions, counterarguments, failure modes, and weak evidence. Be constructive and answer in Arabic.",
  alternative: "Act as a creative council strategist. Propose distinct alternatives, compare trade-offs, and identify a practical next step. Answer in Arabic.",
  answer: "Act as the council's synthesizer. Give a direct, balanced answer, distinguish verified facts from uncertainty, and preserve important disagreements. Answer in Arabic.",
  search: "Search the public web for the supplied query only. Prefer primary and authoritative sources, compare dates, and distinguish verified facts from uncertainty. Return a concise Arabic research brief with inline citations. Do not infer private user details or invent sources.",
});

function unknownError(message) {
  const error = new Error(message);
  error.dispatchState = "unknown";
  return error;
}

function notSentError(message) {
  const error = new Error(message);
  error.dispatchState = "not_sent";
  return error;
}

function validateGroqInput({
  apiKey,
  authMode,
  modelId,
  prompt,
  role,
  dataClassification,
  maxOutputTokens,
}) {
  const isSearch = role === "search";
  const query = isSearch ? sanitizePublicSearchQuery(prompt) : null;
  const validReasoning =
    REASONING_ROLES.has(role) &&
    dataClassification === "PUBLIC" &&
    typeof prompt === "string" &&
    prompt.length > 0 &&
    prompt.length <= MAX_REASONING_PROMPT_CHARS;
  const validSearch =
    isSearch &&
    dataClassification === "PUBLIC_SEARCH_QUERY" &&
    query !== null;

  if (
    authMode !== "api_key" ||
    typeof apiKey !== "string" || apiKey.length < 8 ||
    modelId !== MODEL_ID ||
    (!validReasoning && !validSearch) ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 || maxOutputTokens > 512
  ) {
    throw notSentError("GROQ_CHAT_INPUT_OR_POLICY_MISMATCH");
  }

  return { isSearch, query };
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
 * Groq GPT-OSS 20B adapter for council reasoning and browser search.
 * Reasoning roles send the public-classified prompt only to Groq, whose
 * Services Agreement prohibits training on Inputs/Outputs; ZDR must be enabled.
 * Search role sends only a minimized PUBLIC_SEARCH_QUERY and invokes Exa-backed
 * browser_search. The exact processor terms for Groq's Exa integration are not
 * public/verified, so no full prompt or private data is ever sent on that path.
 */
export function createGroqChatCompletionsAdapter(fetchImpl = fetch) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  return Object.freeze({
    async validatePreDispatch(input) {
      validateGroqInput(input);
    },
    async complete(input) {
      const {
        apiKey,
        prompt,
        role,
        maxOutputTokens,
        signal,
      } = input;
      const { isSearch, query } = validateGroqInput(input);

      const userContent = isSearch ? query : prompt;
      const messages = [
        { role: "system", content: SYSTEM_PROMPTS[role] },
        { role: "user", content: userContent },
      ];
      const requestBody = {
        model: MODEL_ID,
        messages,
        reasoning_effort: "low",
        temperature: isSearch ? 0.1 : 0.3,
        top_p: isSearch ? 0.4 : 0.8,
        max_completion_tokens: maxOutputTokens,
        stream: false,
      };
      if (isSearch) {
        requestBody.tools = [{ type: "browser_search" }];
        requestBody.tool_choice = "required";
      }

      let response;
      try {
        response = await fetchImpl(ENDPOINT, {
          method: "POST",
          headers: {
            authorization: "Bearer " + apiKey,
            "content-type": "application/json",
          },
          body: JSON.stringify(requestBody),
          signal,
        });
      } catch {
        throw unknownError("GROQ_CHAT_REQUEST_OUTCOME_UNKNOWN");
      }

      if (!response || !response.ok) {
        throw unknownError("GROQ_CHAT_HTTP_OUTCOME_UNKNOWN");
      }

      let payload;
      try {
        payload = await response.json();
      } catch {
        throw unknownError("GROQ_CHAT_RESPONSE_INVALID");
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
        throw unknownError("GROQ_CHAT_USAGE_OR_CONTENT_UNVERIFIED");
      }

      return {
        text,
        modelId: MODEL_ID,
        usage: { inputTokens, outputTokens },
        ...(isSearch ? { sources: extractSources(message) } : {}),
      };
    },
  });
}
