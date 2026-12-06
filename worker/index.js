import { createCouncilGateway } from "../src/free-only-gateway.js";
import { D1QuotaLedger } from "../src/d1-quota-ledger.js";
import { createOidcAuthenticator } from "../src/oidc-auth.js";
import {
  D1ProviderRepository,
  D1SecretStore,
} from "../src/d1-provider-repository.js";
import { createAdapterRegistry, createDisabledAdapters } from "../src/provider-adapters.js";
import { createCloudflareWorkersAIAdapter } from "../src/cloudflare-workers-ai-adapter.js";
import { createGroqChatCompletionsAdapter } from "../src/groq-chat-completions-adapter.js";
import { createCouncilOrchestrator } from "../src/council-orchestrator.js";
import { D1WebSearchLedger } from "../src/d1-web-search-ledger.js";
import { createTavilySearchAdapter } from "../src/tavily-search-adapter.js";

export { createDisabledAdapters };

const ANDROID_WEBVIEW_ORIGIN = "https://localhost";
const API_PATHS = new Set(["/v1/respond", "/v1/council/stream", "/v1/research/stream"]);
const ALLOWED_PREFLIGHT_HEADERS = new Set(["authorization", "content-type", "accept"]);

function withCors(response, origin) {
  if (origin !== ANDROID_WEBVIEW_ORIGIN) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", ANDROID_WEBVIEW_ORIGIN);
  headers.set("Vary", headers.has("Vary")
    ? headers.get("Vary") + ", Origin"
    : "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function preflight(request) {
  const origin = request.headers.get("origin");
  const requestedMethod = (request.headers.get("access-control-request-method") || "").toUpperCase();
  const requestedHeaders = (request.headers.get("access-control-request-headers") || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  if (
    origin !== ANDROID_WEBVIEW_ORIGIN ||
    requestedMethod !== "POST" ||
    requestedHeaders.some((header) => !ALLOWED_PREFLIGHT_HEADERS.has(header))
  ) {
    return json(403, { error: "CORS_ORIGIN_OR_METHOD_NOT_ALLOWED" });
  }

  return withCors(new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
      "Access-Control-Max-Age": "600",
      "Cache-Control": "no-store",
    },
  }), origin);
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}


function estimatePromptTokensConservatively(prompt) {
  // Byte-level tokenizers cannot emit more content tokens than UTF-8 bytes.
  // Reserve an additional fixed allowance for message/template overhead.
  // Provider/model-specific pricing then converts this bound into its quota unit.
  const utf8Bytes = new TextEncoder().encode(prompt).byteLength;
  return Math.max(1, utf8Bytes + 256);
}

function readOidcConfiguration(env) {
  if (
    typeof env?.OIDC_ISSUER !== "string" || env.OIDC_ISSUER.length === 0 ||
    typeof env?.OIDC_AUDIENCE !== "string" || env.OIDC_AUDIENCE.length === 0 ||
    typeof env?.OIDC_JWKS_URL !== "string" || env.OIDC_JWKS_URL.length === 0 ||
    typeof env?.OIDC_ALLOWED_SUBJECTS !== "string" ||
    env.OIDC_ALLOWED_SUBJECTS.trim().length === 0 ||
    typeof env?.OIDC_ALLOWED_CLIENT_IDS !== "string" ||
    env.OIDC_ALLOWED_CLIENT_IDS.trim().length === 0
  ) return null;

  const options = {
    issuer: env.OIDC_ISSUER,
    audience: env.OIDC_AUDIENCE,
    jwksUrl: env.OIDC_JWKS_URL,
    allowedSubjects: env.OIDC_ALLOWED_SUBJECTS.split(",").map((value) => value.trim()).filter(Boolean),
    allowedClientIds: env.OIDC_ALLOWED_CLIENT_IDS.split(",").map((value) => value.trim()).filter(Boolean),
  };
  try {
    // Validates trusted URL and allow-list shape without fetching JWKS.
    createOidcAuthenticator(options);
    return options;
  } catch {
    return null;
  }
}

export async function handleWorkerRequest(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");

  if (API_PATHS.has(url.pathname) && origin && origin !== ANDROID_WEBVIEW_ORIGIN) {
    return json(403, { error: "ORIGIN_NOT_ALLOWED" });
  }
  if (API_PATHS.has(url.pathname) && request.method === "OPTIONS") {
    return preflight(request);
  }

  if (url.pathname === "/health") {
    const hasDatabase = Boolean(env?.DB && typeof env.DB.prepare === "function");
    const hasAiBinding = Boolean(env?.AI && typeof env.AI.run === "function");
    const hasOidc = readOidcConfiguration(env) !== null;
    let schemaReady = false;
    if (hasDatabase) {
      try {
        await env.DB.prepare("SELECT auth_mode FROM provider_models LIMIT 0").all();
        await env.DB.prepare("SELECT privacy_exception_acknowledged FROM provider_controls LIMIT 0").all();
        await env.DB.prepare("SELECT privacy_mode FROM provider_models LIMIT 0").all();
        await env.DB.prepare("SELECT reservation_id, status, created_at_ms, dispatch_started_at_ms FROM quota_reservations LIMIT 0").all();
        schemaReady = true;
      } catch {
        schemaReady = false;
      }
    }
    let providerEligible = null;
    if (hasDatabase && schemaReady) {
      try {
        const candidates = await new D1ProviderRepository(env.DB).selectCandidates({
          role: "analysis",
          dataClassification: "PUBLIC",
          limit: 1,
          now: Date.now(),
        });
        providerEligible = Array.isArray(candidates) && candidates.length > 0;
      } catch {
        // The schema exists but eligibility cannot be proven. Never turn that
        // into a positive readiness claim, and never call a provider here.
        providerEligible = null;
      }
    }
    const runtimeReady = hasDatabase && hasAiBinding && hasOidc && schemaReady;
    const inferenceReady = runtimeReady && providerEligible === true;
    return withCors(json(runtimeReady ? 200 : 503, {
      service: "ai-council",
      mode: "staging-runtime",
      status: "ok",
      runtimeReady,
      inferenceReady,
      // Retained for existing deployment checks; this is runtime configuration,
      // not proof that an eligible provider can serve inference.
      apiReady: runtimeReady,
      providerEligible,
      bindings: {
        database: hasDatabase,
        workersAi: hasAiBinding,
        oidc: hasOidc,
        schema: schemaReady,
      },
      liveProviderCalls: inferenceReady ? "quota-and-approval-gated" : "disabled-until-configured",
    }), origin);
  }

  if (url.pathname !== "/v1/respond" && url.pathname !== "/v1/council/stream" && url.pathname !== "/v1/research/stream") {
    return withCors(json(404, { error: "NOT_FOUND" }), origin);
  }

  // D1 and trusted OIDC configuration are mandatory. No shared client
  // bearer secret and no in-memory quota fallback are accepted.
  const oidcConfiguration = readOidcConfiguration(env);
  if (
    !env ||
    !env.DB ||
    typeof env.DB.prepare !== "function" ||
    oidcConfiguration === null
  ) {
    return withCors(json(503, { error: "SERVER_NOT_CONFIGURED_FAIL_CLOSED" }), origin);
  }

  let authenticate;
  try {
    authenticate = createOidcAuthenticator(oidcConfiguration);
  } catch {
    return withCors(json(503, { error: "OIDC_CONFIGURATION_INVALID_FAIL_CLOSED" }), origin);
  }

  const repository = new D1ProviderRepository(env.DB);
  const ledger = new D1QuotaLedger(env.DB);

  const adapterEntries = [{
    adapterId: "groq-chat-completions",
    adapter: createGroqChatCompletionsAdapter(),
  }];
  if (env.AI && typeof env.AI.run === "function") {
    adapterEntries.push({
      adapterId: "cloudflare-workers-ai",
      adapter: createCloudflareWorkersAIAdapter(env.AI),
    });
  }
  const adapters = createAdapterRegistry(adapterEntries);

  const gateway = createCouncilGateway({
    authenticate,
    selectCandidates: (input) => repository.selectCandidates(input),
    getProviderSnapshot: (providerId, windowId) =>
      repository.getSnapshot(providerId, windowId),
    secretStore: new D1SecretStore(env.DB, env),
    adapters,
    quotaLedger: ledger,
    estimatePromptTokens: estimatePromptTokensConservatively,
    newId: () => crypto.randomUUID(),
  });

  const orchestrator = createCouncilOrchestrator({ authenticate, gateway });
  const searchEnabled =
    env.TAVILY_SEARCH_ENABLED === "true" &&
    env.TAVILY_FREE_ONLY_ACK === "researcher-free-no-card-v1" &&
    typeof env.TAVILY_API_KEY === "string" &&
    env.TAVILY_API_KEY.trim().length >= 16;
  let webSearch = null;
  if (searchEnabled) {
    try {
      webSearch = createTavilySearchAdapter({
        apiKey: env.TAVILY_API_KEY,
        ledger: new D1WebSearchLedger(env.DB),
      });
    } catch {
      webSearch = null;
    }
  }
  const researchOrchestrator = createCouncilOrchestrator({
    authenticate,
    gateway,
    search: webSearch,
    requireSearch: true,
    routePath: "/v1/research/stream",
  });

  try {
    const response = url.pathname === "/v1/research/stream"
      ? await researchOrchestrator(request)
      : url.pathname === "/v1/council/stream"
        ? await orchestrator(request)
        : await gateway(request);
    return withCors(response, origin);
  } catch {
    // Never expose database details, binding names, or secret material.
    return withCors(json(503, { error: "GATEWAY_INTERNAL_ERROR_FAIL_CLOSED" }), origin);
  }
}

async function reconciliationSchemaReady(database) {
  // Read-only probe: D1 may restrict sqlite_master introspection through the
  // Worker binding, so validate the exact columns the reconciliation needs.
  await database.prepare(
    "SELECT reservation_id, status, created_at_ms, dispatch_started_at_ms " +
    "FROM quota_reservations LIMIT 1",
  ).all();
  return true;
}

function reconciliationStatusForError(error) {
  const message = String(error?.message || error).toLowerCase();
  return message.includes("no such table") || message.includes("no such column")
    ? "schema_not_ready"
    : "reconciliation_failed";
}

function reconciliationResult(status, result = {}) {
  if (status !== "completed") {
    console.error("SCHEDULED_RECONCILIATION_" + status.toUpperCase());
  }
  return {
    releasedBeforeDispatch: result.releasedBeforeDispatch ?? 0,
    markedUnknownAfterDispatch: result.markedUnknownAfterDispatch ?? 0,
    reconciliationStatus: status,
  };
}

export async function handleScheduledReconciliation(controller, env) {
  if (!env || !env.DB || typeof env.DB.prepare !== "function") {
    throw new Error("D1 binding is required for scheduled reconciliation.");
  }
  const now = controller && Number.isSafeInteger(controller.scheduledTime)
    ? controller.scheduledTime
    : Date.now();

  try {
    if (!(await reconciliationSchemaReady(env.DB))) {
      return reconciliationResult("schema_not_ready");
    }
  } catch (error) {
    return reconciliationResult(reconciliationStatusForError(error));
  }

  try {
    const result = await new D1QuotaLedger(env.DB).reconcileStaleReservations({
      now,
      batchSize: 5,
    });
    return reconciliationResult("completed", result);
  } catch (error) {
    return reconciliationResult(reconciliationStatusForError(error));
  }
}

export default {
  fetch(request, env) {
    return handleWorkerRequest(request, env);
  },
  scheduled(controller, env, ctx) {
    ctx.waitUntil(handleScheduledReconciliation(controller, env));
  },
};
