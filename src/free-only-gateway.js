import { checkDispatchEligibility } from "./free-only-guard.js";
import { sanitizePublicSearchQuery } from "./public-search-query.js";

const MAX_PROVIDER_REQUEST_TIMEOUT_MS = 60_000;

async function invokeAdapterWithTimeout(adapter, input, timeoutMs) {
  const controller = new AbortController();
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error("PROVIDER_REQUEST_TIMEOUT");
      error.dispatchState = "unknown";
      // Reject first so the timeout remains the winning outcome even when an
      // adapter's abort listener rejects synchronously.
      reject(error);
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      Promise.resolve().then(() => adapter.complete({
        ...input,
        signal: controller.signal,
        timeoutMs,
      })),
      timeout,
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

const MAX_BODY_BYTES = 16 * 1024;
const MAX_PROMPT_CHARS = 12_000;
const MAX_OUTPUT_TOKENS = 512;
const ALLOWED_ROLES = new Set(["analysis", "critique", "alternative", "answer", "search"]);

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readRequestTextLimited(request) {
  if (!request.body || typeof request.body.getReader !== "function") return "";

  const reader = request.body.getReader();
  const chunks = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("INVALID_REQUEST_BODY");
      }
      byteLength += value.byteLength;
      if (byteLength > MAX_BODY_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // The size limit is enforced even if cancellation is unavailable.
        }
        return null;
      }
      chunks.push(value);
    }
  } catch {
    throw new Error("INVALID_REQUEST_BODY");
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // A failed stream may already have released its reader.
    }
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("INVALID_REQUEST_BODY");
  }
}

function validTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, reason: "BODY_MUST_BE_OBJECT" };
  }

  const allowedKeys = new Set(["prompt", "role", "dataClassification"]);
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    return { ok: false, reason: "UNSUPPORTED_OR_CLIENT_CONTROLLED_FIELD" };
  }

  if (
    typeof body.prompt !== "string" ||
    body.prompt.trim().length === 0 ||
    body.prompt.length > MAX_PROMPT_CHARS
  ) {
    return { ok: false, reason: "INVALID_PROMPT" };
  }

  if (typeof body.role !== "string" || !ALLOWED_ROLES.has(body.role)) {
    return { ok: false, reason: "INVALID_ROLE" };
  }

  if (body.role === "search") {
    if (body.dataClassification !== "PUBLIC_SEARCH_QUERY") {
      return { ok: false, reason: "SEARCH_REQUIRES_PUBLIC_QUERY_CLASSIFICATION" };
    }
    const query = sanitizePublicSearchQuery(body.prompt);
    if (query === null) {
      return { ok: false, reason: "SEARCH_QUERY_NOT_PUBLIC_OR_SAFE" };
    }
    return { ok: true, value: { ...body, prompt: query } };
  }

  if (body.dataClassification !== "PUBLIC") {
    return { ok: false, reason: "DATA_CLASSIFICATION_NOT_ALLOWED" };
  }

  return { ok: true, value: body };
}

async function releaseReservationOrStop(quotaLedger, reservationId, now = Date.now()) {
  try {
    await quotaLedger.releaseNotSent(reservationId, now, "adapter_confirmed_not_sent");
    return true;
  } catch {
    return false;
  }
}

async function markUnknownAndHold(quotaLedger, reservationId, providerId, reason) {
  const results = await Promise.allSettled([
    quotaLedger.markUnknown(reservationId, providerId, reason),
    quotaLedger.holdProvider(providerId, reason),
  ]);
  return {
    reservationRecorded: results[0].status === "fulfilled",
    providerHeld: results[1].status === "fulfilled",
    safe: results.every((result) => result.status === "fulfilled"),
  };
}

async function holdProviderConfirmed(quotaLedger, providerId, reason) {
  try {
    await quotaLedger.holdProvider(providerId, reason);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a runtime-neutral HTTP handler.
 *
 * All integrations are injected server-side. The request cannot choose a
 * provider, model, endpoint, adapter, API key, or token ceiling.
 */
export function createCouncilGateway(deps) {
  const required = [
    "authenticate",
    "selectCandidates",
    "getProviderSnapshot",
    "secretStore",
    "adapters",
    "quotaLedger",
    "estimatePromptTokens",
    "newId",
  ];

  for (const key of required) {
    if (!deps || deps[key] == null) {
      throw new TypeError("Missing gateway dependency: " + key);
    }
  }

  const methods = [
    ["authenticate", deps.authenticate],
    ["selectCandidates", deps.selectCandidates],
    ["getProviderSnapshot", deps.getProviderSnapshot],
    ["getApiKey", deps.secretStore.getApiKey],
    ["getAdapter", deps.adapters.get],
    ["reserve", deps.quotaLedger.reserve],
    ["markDispatchStarted", deps.quotaLedger.markDispatchStarted],
    ["settle", deps.quotaLedger.settle],
    ["releaseNotSent", deps.quotaLedger.releaseNotSent],
    ["markUnknown", deps.quotaLedger.markUnknown],
    ["holdProvider", deps.quotaLedger.holdProvider],
    ["estimatePromptTokens", deps.estimatePromptTokens],
    ["newId", deps.newId],
  ];

  for (const [name, fn] of methods) {
    if (typeof fn !== "function") {
      throw new TypeError("Gateway dependency must be a function: " + name);
    }
  }

  const clock = typeof deps.clock === "function" ? deps.clock : () => Date.now();
  const providerRequestTimeoutMs = deps.providerRequestTimeoutMs ?? MAX_PROVIDER_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(providerRequestTimeoutMs) ||
      providerRequestTimeoutMs < 1 ||
      providerRequestTimeoutMs > MAX_PROVIDER_REQUEST_TIMEOUT_MS) {
    throw new TypeError("Provider request timeout must be between 1 and 60000 milliseconds.");
  }

  return async function handleCouncilRequest(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/v1/respond") return json(404, { error: "NOT_FOUND" });
    if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });

    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > MAX_BODY_BYTES) return json(413, { error: "REQUEST_TOO_LARGE" });
    if (!String(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
      return json(415, { error: "JSON_REQUIRED" });
    }

    let principal;
    try {
      principal = await deps.authenticate(request);
    } catch {
      return json(503, { error: "AUTHENTICATION_UNAVAILABLE" });
    }
    if (!principal || typeof principal.subjectId !== "string") {
      return json(401, { error: "UNAUTHENTICATED" });
    }

    let raw;
    try {
      raw = await readRequestTextLimited(request);
    } catch {
      return json(400, { error: "INVALID_REQUEST_BODY" });
    }
    if (raw === null) return json(413, { error: "REQUEST_TOO_LARGE" });

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json(400, { error: "INVALID_JSON" });
    }

    const validation = validateBody(parsed);
    if (!validation.ok) return json(400, { error: validation.reason });

    let estimate;
    try {
      estimate = deps.estimatePromptTokens(validation.value.prompt);
    } catch {
      return json(503, { error: "TOKEN_ESTIMATION_UNAVAILABLE" });
    }

    if (!validTokenCount(estimate) || estimate === 0) {
      return json(503, { error: "TOKEN_ESTIMATION_INVALID" });
    }

    const estimatedTokens = estimate + MAX_OUTPUT_TOKENS;
    if (!Number.isSafeInteger(estimatedTokens)) {
      return json(400, { error: "TOKEN_ESTIMATE_TOO_LARGE" });
    }

    let candidates;
    try {
      candidates = await deps.selectCandidates({
        role: validation.value.role,
        dataClassification: validation.value.dataClassification,
        subjectId: principal.subjectId,
      });
    } catch {
      return json(503, { error: "PROVIDER_SELECTION_UNAVAILABLE" });
    }

    if (!Array.isArray(candidates) || candidates.length === 0) {
      return json(503, { error: "NO_ELIGIBLE_FREE_PROVIDER" });
    }

    // Candidate selection is server-controlled. Skip only candidates blocked
    // before dispatch; never retry after a request may have been sent.
    for (const candidate of candidates) {
      if (
        !candidate ||
        typeof candidate.providerId !== "string" ||
        typeof candidate.adapterId !== "string" ||
        typeof candidate.modelId !== "string" ||
        typeof candidate.familyId !== "string" ||
        typeof candidate.windowId !== "string"
      ) {
        continue;
      }

      let snapshot;
      try {
        snapshot = await deps.getProviderSnapshot(candidate.providerId, candidate.windowId);
      } catch {
        continue;
      }

      if (!snapshot || snapshot.providerId !== candidate.providerId) continue;

      const quotaUnit = candidate.quotaUnit ?? "tokens";
      if (
        (quotaUnit !== "tokens" && quotaUnit !== "micro_neurons") ||
        (snapshot.quota?.quotaUnit ?? "tokens") !== quotaUnit
      ) continue;

      const inputUnitsPerToken = candidate.inputUnitsPerToken ??
        (quotaUnit === "tokens" ? 1 : null);
      const outputUnitsPerToken = candidate.outputUnitsPerToken ??
        (quotaUnit === "tokens" ? 1 : null);
      if (
        !Number.isSafeInteger(inputUnitsPerToken) || inputUnitsPerToken <= 0 ||
        !Number.isSafeInteger(outputUnitsPerToken) || outputUnitsPerToken <= 0
      ) continue;

      const estimatedUnits = quotaUnit === "tokens"
        ? estimatedTokens
        : estimate * inputUnitsPerToken + MAX_OUTPUT_TOKENS * outputUnitsPerToken;
      if (!Number.isSafeInteger(estimatedUnits) || estimatedUnits <= 0) continue;

      const eligibility = checkDispatchEligibility(snapshot, clock());
      if (!eligibility.allowed) continue;

      const authMode = candidate.authMode ?? "api_key";
      if (!["api_key", "cloudflare_ai_binding"].includes(authMode)) continue;

      let apiKey = null;
      if (authMode === "api_key") {
        try {
          apiKey = await deps.secretStore.getApiKey(candidate.providerId);
        } catch {
          continue;
        }
        if (typeof apiKey !== "string" || apiKey.length < 8) continue;
      }

      const reservationId = deps.newId();
      if (typeof reservationId !== "string" || reservationId.length < 8) {
        return json(503, { error: "RESERVATION_ID_UNAVAILABLE" });
      }

      let reservation;
      try {
        reservation = await deps.quotaLedger.reserve({
          providerId: candidate.providerId,
          windowId: candidate.windowId,
          reservationId,
          estimatedTokens,
          estimatedUnits,
          quotaUnit,
          inputUnitsPerToken,
          outputUnitsPerToken,
          modelId: candidate.modelId,
          familyId: candidate.familyId,
          now: clock(),
        });
      } catch {
        continue;
      }

      if (!reservation || reservation.ok !== true) continue;

      let adapter;
      try {
        adapter = deps.adapters.get(candidate.adapterId);
      } catch {
        if (!(await releaseReservationOrStop(deps.quotaLedger, reservationId, clock()))) {
          return json(503, { error: "RESERVATION_RELEASE_FAILED_PROVIDER_SELECTION_STOPPED" });
        }
        continue;
      }
      if (!adapter || typeof adapter.complete !== "function") {
        if (!(await releaseReservationOrStop(deps.quotaLedger, reservationId, clock()))) {
          return json(503, { error: "RESERVATION_RELEASE_FAILED_PROVIDER_SELECTION_STOPPED" });
        }
        continue;
      }

      const adapterInput = {
        apiKey,
        authMode,
        modelId: candidate.modelId,
        prompt: validation.value.prompt,
        role: validation.value.role,
        dataClassification: validation.value.dataClassification,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      };

      // Deterministic model/auth/prompt rejection is provably pre-network:
      // release the reservation and continue without holding the provider.
      if (typeof adapter.validatePreDispatch === "function") {
        try {
          await adapter.validatePreDispatch(adapterInput);
        } catch {
          if (!(await releaseReservationOrStop(deps.quotaLedger, reservationId, clock()))) {
            return json(503, { error: "RESERVATION_RELEASE_FAILED_PROVIDER_SELECTION_STOPPED" });
          }
          continue;
        }
      }

      try {
        await deps.quotaLedger.markDispatchStarted(reservationId, clock());
      } catch {
        // The adapter has not been invoked. The marker write itself may have
        // committed even if its response was lost, so do not guess by releasing.
        // Scheduled reconciliation will release an unmarked row or hold a
        // possibly marked row conservatively.
        return json(503, { error: "DISPATCH_MARKER_UNCONFIRMED_NO_RETRY" });
      }

      let result;
      try {
        result = await invokeAdapterWithTimeout(adapter, adapterInput, providerRequestTimeoutMs);
      } catch (error) {
        // The durable dispatch marker has already been written. An adapter error
        // cannot safely prove that the remote provider did not receive the request:
        // a fetch may have started before an abort or transport failure. Never
        // release this reservation or try another provider after this point.
        const safety = await markUnknownAndHold(
          deps.quotaLedger, reservationId, candidate.providerId, "unknown_outcome",
        );
        return safety.safe
          ? json(502, { error: "PROVIDER_OUTCOME_UNKNOWN_PROVIDER_HELD" })
          : json(503, { error: "PROVIDER_SAFETY_STATE_UNCONFIRMED_NO_RETRY" });
      }

      if (
        !result ||
        typeof result.text !== "string" ||
        result.text.length > 20_000 ||
        typeof result.modelId !== "string" ||
        result.modelId !== candidate.modelId ||
        !result.usage ||
        !validTokenCount(result.usage.inputTokens) ||
        result.usage.inputTokens === 0 ||
        !validTokenCount(result.usage.outputTokens) ||
        !Number.isSafeInteger(result.usage.inputTokens + result.usage.outputTokens)
      ) {
        const safety = await markUnknownAndHold(
          deps.quotaLedger, reservationId, candidate.providerId, "usage_or_identity_unverified",
        );
        return safety.safe
          ? json(502, { error: "PROVIDER_RESPONSE_UNVERIFIED_PROVIDER_HELD" })
          : json(503, { error: "PROVIDER_SAFETY_STATE_UNCONFIRMED_NO_RETRY" });
      }

      const actualTokens = result.usage.inputTokens + result.usage.outputTokens;
      const actualUnits = quotaUnit === "tokens"
        ? actualTokens
        : result.usage.inputTokens * inputUnitsPerToken +
          result.usage.outputTokens * outputUnitsPerToken;
      if (!Number.isSafeInteger(actualUnits) || actualUnits < 0) {
        const safety = await markUnknownAndHold(
          deps.quotaLedger, reservationId, candidate.providerId, "usage_or_identity_unverified",
        );
        return safety.safe
          ? json(502, { error: "PROVIDER_RESOURCE_USAGE_UNVERIFIED_PROVIDER_HELD" })
          : json(503, { error: "PROVIDER_SAFETY_STATE_UNCONFIRMED_NO_RETRY" });
      }

      try {
        await deps.quotaLedger.settle(
          reservationId, result.usage, clock(), { actualUnits, quotaUnit },
        );
      } catch {
        const safety = await markUnknownAndHold(
          deps.quotaLedger, reservationId, candidate.providerId, "quota_settlement_failed",
        );
        return safety.safe
          ? json(503, { error: "QUOTA_SETTLEMENT_FAILED_PROVIDER_HELD_NO_RETRY" })
          : json(503, { error: "PROVIDER_SAFETY_STATE_UNCONFIRMED_NO_RETRY" });
      }

      let providerHoldWarning = false;
      if (actualTokens > estimatedTokens || actualUnits > estimatedUnits) {
        const holdReason = actualUnits > estimatedUnits
          ? "resource_usage_exceeded_reservation"
          : "usage_exceeded_reservation";
        providerHoldWarning = !(await holdProviderConfirmed(
          deps.quotaLedger, candidate.providerId, holdReason,
        ));
      }

      return json(200, {
        answer: result.text,
        engine: {
          providerId: candidate.providerId,
          modelId: result.modelId,
          familyId: candidate.familyId,
        },
        usage: {
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          quotaUnit,
          chargedUnits: actualUnits,
        },
        ...(Array.isArray(result.sources) ? {
          sources: result.sources
            .filter((source) =>
              source && typeof source.url === "string" &&
              source.url.startsWith("https://") &&
              typeof source.title === "string"
            )
            .slice(0, 10)
            .map((source) => ({
              url: source.url.slice(0, 2048),
              title: source.title.slice(0, 240),
            })),
        } : {}),
        ...(validation.value.role === "search" && candidate.privacyMode === "emergency_public_query_only" ? {
          searchPrivacy: {
            dataClassification: "PUBLIC_SEARCH_QUERY",
            queryMinimized: true,
            searchSubprocessor: "Exa",
            subprocessorDataUseTermsForGroqIntegration: "not_independently_verified",
            queryDisclosureScope: "minimized_public_query_only",
          },
        } : {}),
        providerHoldWarning,
      });
    }

    return json(503, { error: "NO_ELIGIBLE_FREE_PROVIDER" });
  };
}
