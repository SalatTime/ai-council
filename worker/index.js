import { createCouncilGateway } from "../src/free-only-gateway.js";
import { D1QuotaLedger } from "../src/d1-quota-ledger.js";
import {
  D1AuditLogger,
  D1ProviderRepository,
  D1SecretStore,
} from "../src/d1-provider-repository.js";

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

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

export function createDisabledAdapters() {
  return {
    get(adapterId) {
      if (typeof adapterId !== "string" || adapterId.length === 0) return null;
      return {
        async complete() {
          const error = new Error("LIVE_CONNECTORS_DISABLED");
          error.dispatchState = "not_sent";
          throw error;
        },
      };
    },
  };
}

function estimatePromptTokensConservatively(prompt) {
  // Reserve at least one token per UTF-16 code unit plus the fixed output cap.
  // This deliberately over-reserves rather than risk daily quota overshoot.
  return Math.max(1, prompt.length);
}

export async function handleWorkerRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/health") {
    return json(200, {
      service: "ai-council",
      mode: "scaffold-only",
      liveProviderCalls: "disabled",
    });
  }

  if (url.pathname !== "/v1/respond") return json(404, { error: "NOT_FOUND" });

  // No open endpoint or in-memory quota fallback is allowed.
  if (
    !env ||
    !env.DB ||
    typeof env.DB.prepare !== "function" ||
    typeof env.COUNCIL_ACCESS_TOKEN !== "string" ||
    env.COUNCIL_ACCESS_TOKEN.length < 32
  ) {
    return json(503, { error: "SERVER_NOT_CONFIGURED_FAIL_CLOSED" });
  }

  const repository = new D1ProviderRepository(env.DB);
  const ledger = new D1QuotaLedger(env.DB);
  const audit = new D1AuditLogger(env.DB);

  const gateway = createCouncilGateway({
    authenticate: async (incomingRequest) => {
      const header = incomingRequest.headers.get("authorization") || "";
      const match = /^Bearer ([\s\S]+)$/.exec(header);
      if (!match || !constantTimeEqual(match[1], env.COUNCIL_ACCESS_TOKEN)) {
        return null;
      }
      return { subjectId: "authenticated-client" };
    },
    selectCandidates: (input) => repository.selectCandidates(input),
    getProviderSnapshot: (providerId, windowId) =>
      repository.getSnapshot(providerId, windowId),
    secretStore: new D1SecretStore(env.DB, env),
    adapters: createDisabledAdapters(),
    quotaLedger: ledger,
    audit,
    estimatePromptTokens: estimatePromptTokensConservatively,
    newId: () => crypto.randomUUID(),
  });

  try {
    return await gateway(request);
  } catch {
    // Never expose database details, binding names, or secret material.
    return json(503, { error: "GATEWAY_INTERNAL_ERROR_FAIL_CLOSED" });
  }
}

export default {
  fetch(request, env) {
    return handleWorkerRequest(request, env);
  },
};
