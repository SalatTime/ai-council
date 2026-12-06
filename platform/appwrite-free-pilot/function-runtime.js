import { createOidcAuthenticator } from "../../src/oidc-auth.js";
import { readAppwritePilotConfig } from "./config.js";
import { createAppwriteJobsApi, runAppwriteCouncilJob } from "./jobs.js";
import { AppwriteTablesStore } from "./tables-store.js";
import { createAppwriteTablesDBRestClient } from "./tablesdb-rest.js";
import { createAppwriteCouncilEngine } from "./provider-repository.js";
import { createDisabledAdapters } from "../../src/provider-adapters.js";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;
const MAX_EVENT_BODY_BYTES = 32 * 1024;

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

function splitList(value) {
  return typeof value === "string"
    ? value.split(",").map((item) => item.trim()).filter(Boolean)
    : [];
}

function tableConfig(env) {
  const tables = {
    jobs: env.APPWRITE_JOBS_TABLE_ID || "jobs",
    idempotency: env.APPWRITE_IDEMPOTENCY_TABLE_ID || "idempotency",
    quotaWindows: env.APPWRITE_QUOTA_WINDOWS_TABLE_ID || "quota_windows",
    reservations: env.APPWRITE_RESERVATIONS_TABLE_ID || "reservations",
    providerControls: env.APPWRITE_PROVIDER_CONTROLS_TABLE_ID || "provider_controls",
    providerLocks: env.APPWRITE_PROVIDER_LOCKS_TABLE_ID || "provider_locks",
    providerModels: env.APPWRITE_PROVIDER_MODELS_TABLE_ID || "provider_models",
  };
  if (Object.values(tables).some((id) => !ID_PATTERN.test(id))) {
    throw new Error("APPWRITE_TABLE_CONFIGURATION_INVALID");
  }
  return tables;
}

function runtimeSettings(env, request, fetchImpl, clock) {
  const endpoint = env.APPWRITE_FUNCTION_API_ENDPOINT || env.APPWRITE_ENDPOINT;
  const projectId = env.APPWRITE_FUNCTION_PROJECT_ID || env.APPWRITE_PROJECT_ID;
  const apiKey = request.headers.get("x-appwrite-key") ||
    env.APPWRITE_FUNCTION_API_KEY ||
    env.APPWRITE_API_KEY;

  const config = readAppwritePilotConfig({
    APPWRITE_ENDPOINT: endpoint,
    APPWRITE_PROJECT_ID: projectId,
    APPWRITE_API_KEY: apiKey,
  });
  if (!ID_PATTERN.test(env.APPWRITE_DATABASE_ID || "")) {
    throw new Error("APPWRITE_DATABASE_ID_REQUIRED");
  }

  const client = createAppwriteTablesDBRestClient({
    endpoint: config.endpoint,
    projectId: config.projectId,
    apiKey: config.apiKey,
    fetchImpl,
  });
  const tables = tableConfig(env);
  const store = new AppwriteTablesStore({
    tablesDB: client,
    databaseId: env.APPWRITE_DATABASE_ID,
    tables,
    clock,
  });
  return {
    config,
    client,
    tablesDB: client,
    databaseId: env.APPWRITE_DATABASE_ID,
    store,
    tables,
  };
}

function createOidcAuthenticatorFromEnvironment(env, dependencies = {}) {
  return createOidcAuthenticator({
    issuer: env.OIDC_ISSUER,
    audience: env.OIDC_AUDIENCE,
    jwksUrl: env.OIDC_JWKS_URL,
    allowedSubjects: splitList(env.OIDC_ALLOWED_SUBJECTS),
    allowedClientIds: splitList(env.OIDC_ALLOWED_CLIENT_IDS),
    ...(dependencies.fetchImpl ? { fetchImpl: dependencies.fetchImpl } : {}),
    ...(dependencies.now ? { now: dependencies.now } : {}),
    ...(dependencies.cache ? { cache: dependencies.cache } : {}),
  });
}

async function readLimitedJson(request, maximumBytes) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: false, status: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) return { ok: false, status: 400 };
      bytes += value.byteLength;
      if (bytes > maximumBytes) {
        try { await reader.cancel(); } catch { /* Body is already rejected. */ }
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  } finally {
    try { reader.releaseLock(); } catch { /* Reader may already be released. */ }
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      ok: true,
      value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)),
    };
  } catch {
    return { ok: false, status: 400 };
  }
}

function appwriteFunctionContextRequest(context) {
  const request = context?.req?.raw;
  return request instanceof Request ? request : null;
}

/**
 * HTTP API Function entrypoint factory.
 *
 * Appwrite Function Execute access must include "Any" because the application
 * uses its own verified OIDC issuer, not an Appwrite Account session. The
 * endpoint is still unusable without an allow-listed, valid OIDC access token.
 * Its dynamic API key must be scoped only to the required TablesDB row access.
 */
export function createAppwriteApiFunction({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  authenticate = null,
  storeOverride = null,
  newId = () => crypto.randomUUID(),
} = {}) {
  return async function appwriteJobsApiFunction(context) {
    const request = appwriteFunctionContextRequest(context);
    if (!request || request.headers.get("x-appwrite-trigger") !== "http") {
      return json(404, { error: "NOT_FOUND" });
    }

    try {
      const runtime = storeOverride
        ? { store: storeOverride, config: { liveDispatchEnabled: false, freePlanVerified: false } }
        : runtimeSettings(env, request, fetchImpl, clock);
      const trustedAuthenticator = authenticate ||
        createOidcAuthenticatorFromEnvironment(env, { fetchImpl });
      const handle = createAppwriteJobsApi({
        authenticate: trustedAuthenticator,
        store: runtime.store,
        newId,
      });
      return await handle(request);
    } catch {
      // Do not disclose OIDC settings, API keys, database IDs, or fetch errors.
      return json(503, { error: "APPWRITE_API_NOT_CONFIGURED_FAIL_CLOSED" });
    }
  };
}

function parseJobCreateEvent(eventName, databaseId, jobsTableId) {
  if (typeof eventName !== "string") return null;
  const match = /^tablesdb\.([A-Za-z0-9][A-Za-z0-9._-]{0,35})\.tables\.([A-Za-z0-9][A-Za-z0-9._-]{0,35})\.rows\.([A-Za-z0-9][A-Za-z0-9._-]{0,35})\.create$/
    .exec(eventName);
  if (!match || match[1] !== databaseId || match[2] !== jobsTableId) return null;
  return match[3];
}


async function executeCouncilThroughExistingOrchestrator({
  runtime,
  jobId,
  prompt,
  ownerId,
  cancellation,
  assertDispatchAllowed,
  clock,
}) {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error("APPWRITE_INTERNAL_TOKEN_UNAVAILABLE");
  }
  const internalToken = globalThis.crypto.randomUUID();
  const authenticate = async (request) => {
    if (request.headers.get("authorization") !== "Bearer " + internalToken) return null;
    return { subjectId: ownerId };
  };
  const engine = createAppwriteCouncilEngine({
    tablesDB: runtime.tablesDB,
    databaseId: runtime.databaseId,
    tables: runtime.tables,
    authenticate,
    environment: Object.freeze({}),
    adapters: createDisabledAdapters(),
    clock,
    beforeGatewayRequest: async () => {
      if (await cancellation.isCancelled()) throw new Error("JOB_CANCELLED");
      await assertDispatchAllowed();
    },
  });

  if (engine.liveDispatchEnabled !== false || engine.freePlanVerified !== false) {
    throw new Error("APPWRITE_LIVE_DISPATCH_INVARIANT_FAILED");
  }

  const controller = new AbortController();
  const request = new Request("https://internal.council/v1/council/stream", {
    method: "POST",
    headers: {
      authorization: "Bearer " + internalToken,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      prompt,
      dataClassification: "PUBLIC",
    }),
    signal: controller.signal,
  });
  const response = await engine.orchestrator(request);
  if (!response.ok || !response.body) {
    throw new Error("COUNCIL_ORCHESTRATOR_UNAVAILABLE");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalResult = null;

  const processFrame = async (frame) => {
    let eventName = "message";
    const dataLines = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) return;
    let payload;
    try { payload = JSON.parse(dataLines.join("\n")); }
    catch { throw new Error("COUNCIL_SSE_INVALID"); }

    if (eventName === "stage") {
      const latest = await runtime.store.getJob(jobId);
      if (!latest || latest.cancelRequested === true ||
          latest.status === "cancellation_requested") {
        controller.abort();
        throw new Error("JOB_CANCELLED");
      }
      await runtime.store.updateJob(jobId, {
        progress: {
          stageId: typeof payload.id === "string" ? payload.id : null,
          label: typeof payload.label === "string" ? payload.label.slice(0, 80) : null,
          status: typeof payload.status === "string" ? payload.status : "unknown",
        },
        updatedAt: new Date(clock()).toISOString(),
      }, { expectedVersion: latest.version });
      return;
    }

    if (eventName === "error") {
      if (payload.code === "NO_ELIGIBLE_FREE_PROVIDER" ||
          payload.code === "PROVIDER_SELECTION_UNAVAILABLE") {
        throw new Error("FREE_ONLY_BLOCKED");
      }
      if (payload.code === "COUNCIL_STAGE_GATEWAY_FAILED" &&
          await cancellation.isCancelled()) {
        throw new Error("JOB_CANCELLED");
      }
      throw new Error("COUNCIL_ENGINE_FAILED");
    }

    if (eventName === "done" && typeof payload.answer === "string") {
      finalResult = {
        answer: payload.answer,
        stages: Array.isArray(payload.stages) ? payload.stages : [],
        providerDiversity: payload.providerDiversity ?? "not_guaranteed",
      };
    }
  };

  try {
    while (true) {
      if (await cancellation.isCancelled()) {
        controller.abort();
        throw new Error("JOB_CANCELLED");
      }
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        await processFrame(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) await processFrame(buffer);
  } finally {
    try { reader.releaseLock(); } catch { /* Stream already closed. */ }
  }

  if (!finalResult) throw new Error("FREE_ONLY_BLOCKED");
  return finalResult;
}

/**
 * Event-only worker entrypoint. Configure no Execute access for this Function;
 * subscribe only to tablesdb.<DATABASE_ID>.tables.<JOBS_TABLE_ID>.rows.*.create.
 * The explicit trigger/event checks are defense in depth, not a replacement
 * for the Function's platform-level Execute access configuration.
 */
export function createAppwriteWorkerFunction({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  storeOverride = null,
  tablesDBOverride = null,
  executeCouncilOverride = null,
} = {}) {
  return async function appwriteCouncilWorkerFunction(context) {
    const request = appwriteFunctionContextRequest(context);
    if (!request || request.headers.get("x-appwrite-trigger") !== "event" ||
        request.method !== "POST") {
      return json(404, { error: "NOT_FOUND" });
    }

    let runtime;
    try {
      runtime = storeOverride
        ? {
            store: storeOverride,
            tablesDB: tablesDBOverride,
            databaseId: env.APPWRITE_DATABASE_ID,
            tables: tableConfig(env),
            config: { liveDispatchEnabled: false, freePlanVerified: false },
          }
        : runtimeSettings(env, request, fetchImpl, clock);
    } catch {
      return json(503, { error: "APPWRITE_WORKER_NOT_CONFIGURED_FAIL_CLOSED" });
    }

    const jobId = parseJobCreateEvent(
      request.headers.get("x-appwrite-event"),
      runtime.databaseId || env.APPWRITE_DATABASE_ID,
      runtime.tables.jobs,
    );
    if (!jobId) return json(404, { error: "UNEXPECTED_EVENT_SOURCE" });

    const parsed = await readLimitedJson(request, MAX_EVENT_BODY_BYTES);
    if (!parsed.ok) return json(parsed.status, { error: "INVALID_EVENT_BODY" });
    const eventRow = parsed.value;
    if (!eventRow || typeof eventRow !== "object" ||
        Array.isArray(eventRow) || eventRow.$id !== jobId) {
      return json(400, { error: "EVENT_ROW_ID_MISMATCH" });
    }

    try {
      const job = await runtime.store.getJob(jobId);
      if (!job || job.$id !== jobId ||
          typeof job.ownerId !== "string" || !job.ownerId ||
          job.confirmedPublic !== true) {
        return json(404, { error: "JOB_NOT_FOUND" });
      }

      const claim = await runtime.store.claimJobEvent({ jobId, now: clock() });
      if (!claim.claimed) {
        return json(200, {
          accepted: true,
          duplicate: true,
          reason: claim.reason,
        });
      }

      if (!executeCouncilOverride && !runtime.tablesDB) {
        return json(503, { error: "APPWRITE_WORKER_TABLESDB_REQUIRED" });
      }

      // The existing Council SSE orchestrator is invoked below, but this
      // pilot's provider repository hard-disables candidate selection and the
      // registry contains disabled adapters only. It must terminate blocked.
      const result = await runAppwriteCouncilJob({
        jobId,
        store: runtime.store,
        // This permits only the internal, disabled-adapter orchestrator to
        // start. The engine's hard-false selection gate returns no candidates,
        // and its adapter registry is composed exclusively of disabled stubs.
        dispatchGuard: async () => ({
          allowed: true,
          reason: "DISABLED_ADAPTER_ORCHESTRATION_ONLY",
        }),
        executeCouncil: executeCouncilOverride
          ? (args) => executeCouncilOverride(args)
          : (args) => executeCouncilThroughExistingOrchestrator({
              runtime,
              jobId,
              ...args,
              clock,
            }),
      });
      return json(202, {
        accepted: true,
        jobId,
        status: result.status ?? "blocked",
        dispatch: "disabled",
      });
    } catch {
      // Keep ambiguous worker state for lease-based recovery; never dispatch.
      return json(503, { error: "APPWRITE_WORKER_EXECUTION_FAILED_FAIL_CLOSED" });
    }
  };
}

export default createAppwriteApiFunction();
