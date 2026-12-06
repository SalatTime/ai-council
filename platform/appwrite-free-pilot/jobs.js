const MAX_BODY_BYTES = 16 * 1024;
const MAX_PROMPT_CHARS = 4_000;
const TERMINAL_STATES = new Set(["completed", "failed", "cancelled", "blocked"]);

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

async function readJsonLimited(request) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) return { ok: false, status: 413 };

  if (!request.body) return { ok: false, status: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) return { ok: false, status: 400 };
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* Size limit remains enforced. */ }
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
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
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, status: 400 };
  }
}

/**
 * Store contract:
 * - createJob(row, { idempotencyKey }) must enforce uniqueness atomically.
 * - getJob(id) and updateJob(id, patch, { expectedVersion }) must be
 *   owner-independent storage primitives; this API performs owner checks.
 * - list/update event permissions must be restricted to the authenticated
 *   owner by the Appwrite adapter, not by browser-supplied permissions.
 *
 * This adapter accepts a storage port so it can be tested without Appwrite
 * credentials and without network access. It does not dispatch model calls.
 */
export function createAppwriteJobsApi({ authenticate, store, newId }) {
  if (typeof authenticate !== "function" ||
      typeof newId !== "function" ||
      !store ||
      typeof store.createJob !== "function" ||
      typeof store.getJob !== "function" ||
      typeof store.updateJob !== "function") {
    throw new TypeError("APPWRITE_JOBS_API_DEPENDENCIES_INVALID");
  }

  return async function handle(request) {
    let principal;
    try {
      principal = await authenticate(request);
    } catch {
      return json(503, { error: "AUTHENTICATION_UNAVAILABLE" });
    }
    if (!principal || typeof principal.subjectId !== "string" || !principal.subjectId) {
      return json(401, { error: "UNAUTHENTICATED" });
    }

    const url = new URL(request.url);
    if (url.pathname === "/v1/jobs" && request.method === "POST") {
      if (!String(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
        return json(415, { error: "JSON_REQUIRED" });
      }
      const body = await readJsonLimited(request);
      if (!body.ok) return json(body.status, { error: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" });
      if (!body.value || typeof body.value !== "object" || Array.isArray(body.value) ||
          Object.keys(body.value).some((key) => key !== "prompt" && key !== "confirmedPublic")) {
        return json(400, { error: "INVALID_JOB_BODY" });
      }
      if (typeof body.value.prompt !== "string" ||
          body.value.prompt.trim().length === 0 ||
          body.value.prompt.length > MAX_PROMPT_CHARS) {
        return json(400, { error: "INVALID_PROMPT" });
      }
      if (body.value.confirmedPublic !== true) {
        return json(400, { error: "PUBLIC_CONFIRMATION_REQUIRED" });
      }

      const idempotencyKey = request.headers.get("idempotency-key");
      if (idempotencyKey === null) {
        return json(400, { error: "IDEMPOTENCY_KEY_REQUIRED" });
      }
      if (idempotencyKey.length < 8 || idempotencyKey.length > 128 ||
          !/^[a-zA-Z0-9._:-]+$/.test(idempotencyKey)) {
        return json(400, { error: "INVALID_IDEMPOTENCY_KEY" });
      }

      const id = newId();
      try {
        const job = await store.createJob({
          $id: id,
          ownerId: principal.subjectId,
          status: "queued",
          prompt: body.value.prompt.trim(),
          confirmedPublic: true,
          cancelRequested: false,
          version: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }, { idempotencyKey });
        return json(202, { id: job.$id, status: job.status });
      } catch (error) {
        if (error?.code === "IDEMPOTENCY_CONFLICT") {
          return json(409, { error: "IDEMPOTENCY_CONFLICT" });
        }
        return json(503, { error: "JOB_STORAGE_UNAVAILABLE" });
      }
    }

    const match = url.pathname.match(/^\/v1\/jobs\/([A-Za-z0-9._-]+)$/);
    if (!match) return json(404, { error: "NOT_FOUND" });
    const jobId = match[1];

    let job;
    try {
      job = await store.getJob(jobId);
    } catch {
      return json(503, { error: "JOB_STORAGE_UNAVAILABLE" });
    }
    if (!job || job.ownerId !== principal.subjectId) {
      return json(404, { error: "NOT_FOUND" });
    }

    if (request.method === "GET") {
      return json(200, {
        id: job.$id,
        status: job.status,
        progress: job.progress ?? null,
        result: job.status === "completed" ? job.result ?? null : null,
        error: job.status === "failed" || job.status === "blocked" ? job.publicError ?? null : null,
        updatedAt: job.updatedAt,
      });
    }

    if (request.method === "DELETE") {
      if (TERMINAL_STATES.has(job.status)) {
        return json(409, { error: "JOB_ALREADY_TERMINAL" });
      }
      try {
        await store.updateJob(jobId, {
          cancelRequested: true,
          status: "cancellation_requested",
          updatedAt: new Date().toISOString(),
        }, { expectedVersion: job.version });
        return json(202, { id: jobId, status: "cancellation_requested" });
      } catch (error) {
        if (error?.code === "VERSION_CONFLICT") {
          return json(409, { error: "JOB_STATE_CHANGED_RETRY" });
        }
        return json(503, { error: "JOB_STORAGE_UNAVAILABLE" });
      }
    }

    return json(405, { error: "METHOD_NOT_ALLOWED" });
  };
}

/**
 * Background worker contract. The dispatcher is mandatory and must call the
 * project's Free-Only guard immediately before each provider dispatch.
 * This pilot deliberately has no default provider implementation.
 */
export async function runAppwriteCouncilJob({ jobId, store, executeCouncil, dispatchGuard }) {
  if (!jobId || !store || typeof store.getJob !== "function" ||
      typeof store.updateJob !== "function" ||
      typeof executeCouncil !== "function" ||
      typeof dispatchGuard !== "function") {
    throw new TypeError("APPWRITE_JOB_WORKER_DEPENDENCIES_INVALID");
  }

  const job = await store.getJob(jobId);
  if (!job || job.status !== "queued") return { started: false, reason: "JOB_NOT_QUEUED" };
  if (job.cancelRequested) return { started: false, reason: "CANCELLED_BEFORE_START" };

  const eligibility = await dispatchGuard(job);
  if (!eligibility || eligibility.allowed !== true) {
    await store.updateJob(jobId, {
      status: "blocked",
      publicError: "NO_VERIFIED_FREE_PROVIDER",
      updatedAt: new Date().toISOString(),
    }, { expectedVersion: job.version });
    return { started: false, reason: "FREE_ONLY_BLOCKED" };
  }

  await store.updateJob(jobId, {
    status: "running",
    updatedAt: new Date().toISOString(),
  }, { expectedVersion: job.version });

  const cancellation = {
    isCancelled: async () => {
      const latest = await store.getJob(jobId);
      return !latest || latest.cancelRequested === true ||
        latest.status === "cancellation_requested";
    },
  };

  try {
    const result = await executeCouncil({
      prompt: job.prompt,
      ownerId: job.ownerId,
      cancellation,
      assertDispatchAllowed: async () => {
        const current = await cancellation.isCancelled();
        if (current) throw new Error("JOB_CANCELLED");
        const latestEligibility = await dispatchGuard(job);
        if (!latestEligibility || latestEligibility.allowed !== true) {
          throw new Error("FREE_ONLY_BLOCKED");
        }
      },
    });

    const latest = await store.getJob(jobId);
    if (!latest) return { started: true, status: "cancelled" };
    if (latest.cancelRequested || latest.status === "cancellation_requested") {
      await store.updateJob(jobId, {
        status: "cancelled",
        result: null,
        updatedAt: new Date().toISOString(),
      }, { expectedVersion: latest.version });
      return { started: true, status: "cancelled" };
    }
    await store.updateJob(jobId, {
      status: "completed",
      result,
      updatedAt: new Date().toISOString(),
    }, { expectedVersion: latest.version });
    return { started: true, status: "completed" };
  } catch (error) {
    const latest = await store.getJob(jobId);
    if (!latest) return { started: true, status: "cancelled" };
    if (TERMINAL_STATES.has(latest.status)) {
      return { started: true, status: latest.status };
    }
    const cancelled = error?.message === "JOB_CANCELLED" ||
      latest.cancelRequested === true ||
      latest.status === "cancellation_requested";
    const blocked = error?.message === "FREE_ONLY_BLOCKED" ||
      error?.message === "APPWRITE_LIVE_DISPATCH_DISABLED";
    const status = cancelled ? "cancelled" : blocked ? "blocked" : "failed";
    await store.updateJob(jobId, {
      status,
      result: null,
      publicError: cancelled ? null :
        blocked ? "NO_VERIFIED_FREE_PROVIDER" : "COUNCIL_EXECUTION_FAILED",
      updatedAt: new Date().toISOString(),
    }, { expectedVersion: latest.version });
    return { started: true, status };
  }
}
