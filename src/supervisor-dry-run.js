/**
 * Deterministic, read-only planning for the AndroidHarness supervisor.
 *
 * This module never dispatches workers, performs network requests, changes
 * repository state, or reads ambient process state. Callers must supply a
 * complete immutable snapshot, including its observation time.
 */

const READ_ONLY_KINDS = new Set(["analysis", "review", "test"]);
const TASK_KINDS = new Set([...READ_ONLY_KINDS, "implementation"]);
const QUOTA_EVIDENCE_SOURCES = new Set([
  "provider_dashboard",
  "provider_api",
  "documented_limit_with_local_counter",
]);
const DISPATCH_STATUSES = new Set([
  "running",
  "unknown",
  "completed",
  "failed",
  "cancelled",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function timestamp(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || value.some((item) =>
    typeof item !== "string" || item.trim() === ""
  )) {
    throw new TypeError(`${label} must be an array of non-empty strings.`);
  }
}

function validateOwnedPath(path) {
  if (
    typeof path !== "string" ||
    path.trim() === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0")
  ) {
    throw new TypeError("unsafe owned path");
  }

  const segments = path.split("/");
  if (segments.some((segment) =>
    segment === "" || segment === "." || segment === ".."
  )) {
    throw new TypeError("unsafe owned path");
  }
}

function pathsOverlap(left, right) {
  return left === right ||
    left.startsWith(right + "/") ||
    right.startsWith(left + "/");
}

function validateSnapshot(snapshot, options) {
  if (!isRecord(snapshot)) {
    throw new TypeError("snapshot must be an object");
  }

  const now = timestamp(snapshot.now);
  if (now === null) {
    throw new TypeError("snapshot.now must be a valid ISO timestamp");
  }
  if (!Number.isSafeInteger(snapshot.currentEpoch) || snapshot.currentEpoch < 0) {
    throw new TypeError("snapshot.currentEpoch must be a non-negative safe integer");
  }
  if (!isRecord(snapshot.engines)) {
    throw new TypeError("snapshot.engines must be an object");
  }
  if (!Array.isArray(snapshot.tasks)) {
    throw new TypeError("snapshot.tasks must be an array");
  }
  assertStringArray(snapshot.completedTaskIds, "snapshot.completedTaskIds");
  if (!Array.isArray(snapshot.dispatchLedger)) {
    throw new TypeError("snapshot.dispatchLedger must be an array");
  }
  if (!Array.isArray(snapshot.activeLeases)) {
    throw new TypeError("snapshot.activeLeases must be an array");
  }

  const taskIds = new Set();
  for (const task of snapshot.tasks) {
    if (!isRecord(task) || typeof task.id !== "string" || task.id.trim() === "") {
      throw new TypeError("every task must have a non-empty id");
    }
    if (taskIds.has(task.id)) {
      throw new TypeError(`duplicate task id: ${task.id}`);
    }
    taskIds.add(task.id);

    if (!TASK_KINDS.has(task.kind)) {
      throw new TypeError(`unsupported task kind: ${String(task.kind)}`);
    }
    if (typeof task.engineId !== "string" || task.engineId.trim() === "") {
      throw new TypeError(`task ${task.id} must have an engineId`);
    }
    assertStringArray(task.dependsOn, `task ${task.id}.dependsOn`);
    assertStringArray(task.ownedPaths, `task ${task.id}.ownedPaths`);

    if (task.kind === "implementation") {
      if (task.ownedPaths.length === 0) {
        throw new TypeError(`implementation task ${task.id} must own at least one path`);
      }
      for (const path of task.ownedPaths) validateOwnedPath(path);
    } else if (task.ownedPaths.length > 0) {
      throw new TypeError(`read-only task ${task.id} cannot own write paths`);
    }

    if (!Number.isSafeInteger(task.estimatedUnits) || task.estimatedUnits <= 0) {
      throw new TypeError(`task ${task.id}.estimatedUnits must be a positive safe integer`);
    }
  }

  if (new Set(snapshot.completedTaskIds).size !== snapshot.completedTaskIds.length) {
    throw new TypeError("snapshot.completedTaskIds must not contain duplicates");
  }

  const dispatchTaskIds = new Set();
  for (const record of snapshot.dispatchLedger) {
    if (
      !isRecord(record) ||
      typeof record.taskId !== "string" ||
      record.taskId.trim() === "" ||
      !DISPATCH_STATUSES.has(record.status) ||
      !Number.isSafeInteger(record.epoch) ||
      record.epoch < 0
    ) {
      throw new TypeError("dispatchLedger contains an invalid record");
    }
    if (dispatchTaskIds.has(record.taskId)) {
      throw new TypeError(`duplicate dispatch ledger task id: ${record.taskId}`);
    }
    dispatchTaskIds.add(record.taskId);
  }

  for (const lease of snapshot.activeLeases) {
    if (!isRecord(lease)) {
      throw new TypeError("activeLeases contains an invalid record");
    }
    const expiresAt = timestamp(lease.expiresAt);
    if (
      typeof lease.taskId !== "string" ||
      lease.taskId.trim() === "" ||
      !Number.isSafeInteger(lease.epoch) ||
      lease.epoch < 0 ||
      expiresAt === null
    ) {
      throw new TypeError("activeLeases contains an invalid record");
    }
    assertStringArray(lease.ownedPaths, "active lease ownedPaths");
    if (lease.ownedPaths.length === 0) {
      throw new TypeError("active lease must own at least one path");
    }
    for (const path of lease.ownedPaths) validateOwnedPath(path);
  }

  const maxParallelReadOnly = options.maxParallelReadOnly ?? 4;
  if (!Number.isSafeInteger(maxParallelReadOnly) || maxParallelReadOnly < 1) {
    throw new TypeError("maxParallelReadOnly must be a positive safe integer");
  }

  return {
    now,
    maxParallelReadOnly,
    completedTaskIds: new Set(snapshot.completedTaskIds),
    dispatchByTaskId: new Map(
      snapshot.dispatchLedger.map((record) => [record.taskId, record]),
    ),
    liveWriterLeases: snapshot.activeLeases.filter((lease) =>
      timestamp(lease.expiresAt) > now
    ),
  };
}

function engineEligibility(engine, now) {
  if (!isRecord(engine) || engine.freeStatus !== "VERIFIED_FREE") {
    return { allowed: false, reason: "QUOTA_UNKNOWN" };
  }

  const billing = engine.billing;
  if (
    !isRecord(billing) ||
    billing.verification !== "no_paid_path_confirmed" ||
    billing.paidPathEnabled !== false ||
    billing.overageEnabled !== false ||
    billing.autoRechargeEnabled !== false ||
    billing.cardRequired !== false ||
    billing.cardPresent !== false
  ) {
    return { allowed: false, reason: "BILLING_UNSAFE" };
  }

  const quota = engine.quota;
  if (!isRecord(quota)) {
    return { allowed: false, reason: "QUOTA_UNKNOWN" };
  }
  if (quota.state === "exhausted" || quota.state === "trial_expired") {
    return { allowed: false, reason: "QUOTA_EXHAUSTED" };
  }
  if (quota.state !== "available") {
    return { allowed: false, reason: "QUOTA_UNKNOWN" };
  }
  if (!QUOTA_EVIDENCE_SOURCES.has(quota.evidenceSource)) {
    return { allowed: false, reason: "QUOTA_UNKNOWN" };
  }

  const checkedAt = timestamp(quota.checkedAt);
  const validUntil = timestamp(quota.validUntil);
  if (checkedAt === null || validUntil === null || validUntil <= checkedAt) {
    return { allowed: false, reason: "QUOTA_UNKNOWN" };
  }
  if (checkedAt > now || validUntil <= now) {
    return { allowed: false, reason: "QUOTA_EVIDENCE_STALE" };
  }

  if (
    !Number.isSafeInteger(quota.remainingRequests) ||
    !Number.isSafeInteger(quota.remainingUnits) ||
    quota.remainingRequests < 0 ||
    quota.remainingUnits < 0
  ) {
    return { allowed: false, reason: "QUOTA_UNKNOWN" };
  }
  if (quota.remainingRequests === 0 || quota.remainingUnits === 0) {
    return { allowed: false, reason: "QUOTA_EXHAUSTED" };
  }

  return {
    allowed: true,
    remainingRequests: quota.remainingRequests,
    remainingUnits: quota.remainingUnits,
  };
}

/**
 * Produce proposed actions from a caller-supplied snapshot.
 *
 * Read-only tasks may be proposed in one bounded parallel group. A maximum of
 * one implementation writer is proposed, and any unexpired writer lease blocks
 * all new writers. Prior dispatch records must be reconciled before a task can
 * be proposed again. Identical inputs produce identical outputs.
 */
export function planSupervisorDryRun(snapshot, options = {}) {
  const validated = validateSnapshot(snapshot, options);
  const actions = [];
  const blocked = [];
  const plannedRequests = new Map();
  const plannedUnits = new Map();
  let selectedWriter = false;
  let selectedReadOnly = 0;

  const completed = validated.completedTaskIds;
  const addBlocked = (task, reason, details = {}) => {
    blocked.push({
      taskId: task.id,
      engineId: task.engineId,
      reason,
      ...details,
    });
  };

  for (const task of snapshot.tasks) {
    if (completed.has(task.id)) continue;

    const priorDispatch = validated.dispatchByTaskId.get(task.id);
    if (priorDispatch) {
      addBlocked(
        task,
        priorDispatch.epoch === snapshot.currentEpoch
          ? "DISPATCH_RECONCILIATION_REQUIRED"
          : "STALE_EPOCH",
        { dispatchStatus: priorDispatch.status, dispatchEpoch: priorDispatch.epoch },
      );
      continue;
    }

    if (task.dependsOn.some((dependencyId) => !completed.has(dependencyId))) {
      addBlocked(task, "DEPENDENCY_INCOMPLETE");
      continue;
    }

    const eligibility = engineEligibility(snapshot.engines[task.engineId], validated.now);
    if (!eligibility.allowed) {
      addBlocked(task, eligibility.reason);
      continue;
    }

    const usedRequests = plannedRequests.get(task.engineId) ?? 0;
    const usedUnits = plannedUnits.get(task.engineId) ?? 0;
    if (
      usedRequests + 1 > eligibility.remainingRequests ||
      usedUnits + task.estimatedUnits > eligibility.remainingUnits
    ) {
      addBlocked(task, "QUOTA_EXHAUSTED");
      continue;
    }

    if (READ_ONLY_KINDS.has(task.kind)) {
      if (selectedReadOnly >= validated.maxParallelReadOnly) {
        addBlocked(task, "READ_ONLY_CAPACITY_REACHED");
        continue;
      }

      actions.push({
        type: "WOULD_DISPATCH",
        taskId: task.id,
        kind: task.kind,
        engineId: task.engineId,
        parallelGroup: "read-only-parallel-1",
        reason: "ELIGIBLE_READ_ONLY_TASK",
      });
      selectedReadOnly += 1;
    } else {
      if (validated.liveWriterLeases.length > 0) {
        const overlapsActiveLease = validated.liveWriterLeases.some((lease) =>
          lease.ownedPaths.some((leasePath) =>
            task.ownedPaths.some((taskPath) => pathsOverlap(leasePath, taskPath))
          )
        );
        addBlocked(task, "WRITER_LEASE_ACTIVE", { overlapsActiveLease });
        continue;
      }
      if (selectedWriter) {
        addBlocked(task, "WRITER_ALREADY_SELECTED");
        continue;
      }

      actions.push({
        type: "WOULD_DISPATCH",
        taskId: task.id,
        kind: task.kind,
        engineId: task.engineId,
        parallelGroup: null,
        reason: "SOLE_IMPLEMENTATION_WRITER",
      });
      selectedWriter = true;
    }

    plannedRequests.set(task.engineId, usedRequests + 1);
    plannedUnits.set(task.engineId, usedUnits + task.estimatedUnits);
  }

  return {
    mode: "DRY_RUN",
    noExternalCalls: true,
    actions,
    blocked,
    summary: {
      plannedReadOnly: selectedReadOnly,
      plannedWriters: selectedWriter ? 1 : 0,
      blockedTasks: blocked.length,
      proposedActions: actions.length,
    },
  };
}
