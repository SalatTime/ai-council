const MODEL_ID = "@cf/zai-org/glm-4.7-flash";
const ROLE_INSTRUCTIONS = Object.freeze({
  analysis: "Analyze the request carefully. Separate verified facts, assumptions, and uncertainty.",
  critique: "Independently critique the proposed reasoning. Identify errors, risks, and missing evidence.",
  alternative: "Propose a materially different, practical alternative and explain its trade-offs.",
  answer: "Give a clear, accurate answer. Do not invent sources, tool use, or provider activity.",
});

function usageError(message) {
  const error = new Error(message);
  error.dispatchState = "unknown";
  return error;
}

function notSentError(message) {
  const error = new Error(message);
  error.dispatchState = "not_sent";
  return error;
}

function validateCloudflareInput({
  authMode,
  apiKey,
  modelId,
  prompt,
  role,
  maxOutputTokens,
}) {
  if (authMode !== "cloudflare_ai_binding" || apiKey !== null) {
    throw notSentError("CLOUDFLARE_AI_BINDING_AUTH_MODE_MISMATCH");
  }
  if (modelId !== MODEL_ID) {
    throw notSentError("CLOUDFLARE_AI_MODEL_NOT_ALLOWLISTED");
  }
  if (
    typeof prompt !== "string" || prompt.trim() === "" ||
    !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 ||
    maxOutputTokens > 512 ||
    !Object.hasOwn(ROLE_INSTRUCTIONS, role)
  ) {
    throw notSentError("CLOUDFLARE_AI_INVALID_INPUT");
  }
}

/**
 * Cloudflare Workers AI binding adapter.
 * No provider API key is accepted or read. The exact model is pinned so a
 * database mistake cannot silently route to a paid-only model.
 */
export function createCloudflareWorkersAIAdapter(ai) {
  if (!ai || typeof ai.run !== "function") {
    throw new TypeError("A Cloudflare Workers AI binding is required.");
  }

  return Object.freeze({
    async validatePreDispatch(input) {
      validateCloudflareInput(input);
    },
    async complete(input) {
      validateCloudflareInput(input);
      const { prompt, role, maxOutputTokens } = input;

      let result;
      try {
        result = await ai.run(MODEL_ID, {
          messages: [
            { role: "system", content: ROLE_INSTRUCTIONS[role] },
            { role: "user", content: prompt },
          ],
          max_tokens: maxOutputTokens,
          stream: false,
        }, {
          // Do not queue behind temporary capacity pressure.
          rejectIfBusy: true,
        });
      } catch {
        throw usageError("CLOUDFLARE_AI_REQUEST_OUTCOME_UNKNOWN");
      }

      const text = result?.response;
      const inputTokens = result?.usage?.prompt_tokens;
      const outputTokens = result?.usage?.completion_tokens;
      if (
        typeof text !== "string" || text.length === 0 || text.length > 20_000 ||
        !Number.isSafeInteger(inputTokens) || inputTokens <= 0 ||
        !Number.isSafeInteger(outputTokens) || outputTokens < 0
      ) {
        throw usageError("CLOUDFLARE_AI_RESPONSE_OR_USAGE_UNVERIFIED");
      }

      return {
        text,
        modelId: MODEL_ID,
        usage: { inputTokens, outputTokens },
      };
    },
  });
}
