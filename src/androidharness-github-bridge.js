/**
 * Restricted GitHub inbox/receipt/heartbeat bridge for AndroidHarness.
 *
 * It reads only the repository owner's commands from Issue #45. It never
 * executes commands, starts agents, invokes models, or reads ambient secrets.
 */

export const ANDROIDHARNESS_INBOX = Object.freeze({
  owner: "SalatTime",
  repository: "ai-council",
  issueNumber: 45,
  commandPrefix: "/ah-v1 ",
  receiptPrefix: "/ah-receipt-v1 ",
  heartbeatPrefix: "/ah-heartbeat-v1 ",
});

const GITHUB_API = "https://api.github.com";
const MAX_PAGES = 20;
const PAGE_SIZE = 100;
const ALLOWED_ACTIONS = new Set(["status", "dry_run"]);
const ALLOWED_RECEIPT_STATUSES = new Set([
  "received",
  "completed",
  "blocked",
  "failed",
]);
const ALLOWED_SUMMARY_CODES = new Set([
  "STATUS_READY",
  "DRY_RUN_READY",
  "NO_SAFE_TASK",
  "QUOTA_UNKNOWN",
  "QUOTA_EXHAUSTED",
  "DISPATCH_RECONCILIATION_REQUIRED",
  "ANDROIDHARNESS_UNAVAILABLE",
  "LOCAL_ERROR",
]);
const ALLOWED_HEARTBEAT_SCHEDULERS = new Set([
  "work_manager",
  "alarm_manager",
]);
const ALLOWED_HEARTBEAT_STATUSES = new Set([
  "completed",
  "blocked",
  "failed",
]);
const HEARTBEAT_KEYS = Object.freeze([
  "instanceId",
  "runId",
  "sequence",
  "scheduler",
  "intervalMinutes",
  "scheduledFor",
  "startedAt",
  "completedAt",
  "nextScheduledAt",
  "status",
  "summaryCode",
  "checks",
]);

function positiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(label + " must be a positive safe integer");
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function githubUrl(path) {
  return GITHUB_API + "/repos/" + ANDROIDHARNESS_INBOX.owner + "/" +
    ANDROIDHARNESS_INBOX.repository + path;
}

function safeHttpError(status, operation) {
  return new Error("GitHub " + operation + " failed (HTTP " + status + ").");
}

function isUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseUtcTimestamp(value, label) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
  ) {
    throw new TypeError(label + " must be an ISO-8601 UTC timestamp");
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new TypeError(label + " is not a valid timestamp");
  }
  return timestamp;
}

/**
 * Validate a single heartbeat payload. It carries only bounded scheduler
 * metadata and fixed check names; it cannot carry logs, paths, secrets,
 * prompts, arbitrary task output, or command text.
 */
export function validateHeartbeat(value) {
  if (!isRecord(value)) {
    throw new TypeError("heartbeat must be a JSON object");
  }

  const keys = Object.keys(value).sort();
  const expectedKeys = [...HEARTBEAT_KEYS].sort();
  if (
    keys.length !== expectedKeys.length ||
    keys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new TypeError("heartbeat contains missing or unsupported fields");
  }

  if (!isUuid(value.instanceId)) {
    throw new TypeError("instanceId must be a non-identifying UUID");
  }
  if (!isUuid(value.runId)) {
    throw new TypeError("runId must be a UUID");
  }
  positiveSafeInteger(value.sequence, "sequence");
  if (!ALLOWED_HEARTBEAT_SCHEDULERS.has(value.scheduler)) {
    throw new TypeError("scheduler is not allowlisted");
  }
  if (value.intervalMinutes !== 60) {
    throw new TypeError("intervalMinutes must be exactly 60");
  }
  if (!ALLOWED_HEARTBEAT_STATUSES.has(value.status)) {
    throw new TypeError("heartbeat status is not allowlisted");
  }
  if (!ALLOWED_SUMMARY_CODES.has(value.summaryCode)) {
    throw new TypeError("heartbeat summaryCode is not allowlisted");
  }
  if (
    !Array.isArray(value.checks) ||
    value.checks.length !== 2 ||
    value.checks[0] !== "status" ||
    value.checks[1] !== "dry_run"
  ) {
    throw new TypeError("checks must contain status and dry_run in order");
  }

  const scheduledFor = parseUtcTimestamp(value.scheduledFor, "scheduledFor");
  const startedAt = parseUtcTimestamp(value.startedAt, "startedAt");
  const completedAt = parseUtcTimestamp(value.completedAt, "completedAt");
  const nextScheduledAt = parseUtcTimestamp(value.nextScheduledAt, "nextScheduledAt");

  if (completedAt < startedAt) {
    throw new TypeError("completedAt cannot be earlier than startedAt");
  }
  if (nextScheduledAt <= completedAt) {
    throw new TypeError("nextScheduledAt must be later than completedAt");
  }
  if (nextScheduledAt - scheduledFor !== 60 * 60 * 1000) {
    throw new TypeError("nextScheduledAt must be one hour after scheduledFor");
  }

  return Object.freeze({
    instanceId: value.instanceId,
    runId: value.runId,
    sequence: value.sequence,
    scheduler: value.scheduler,
    intervalMinutes: value.intervalMinutes,
    scheduledFor: value.scheduledFor,
    startedAt: value.startedAt,
    completedAt: value.completedAt,
    nextScheduledAt: value.nextScheduledAt,
    status: value.status,
    summaryCode: value.summaryCode,
    checks: Object.freeze(["status", "dry_run"]),
  });
}

/**
 * Parse an owner heartbeat comment. Ordinary discussion and other authors
 * are ignored. Invalid recognized heartbeat comments are rejected.
 */
export function parseHeartbeatComment(comment) {
  if (!isRecord(comment)) return null;
  if (comment.user?.login !== ANDROIDHARNESS_INBOX.owner) return null;
  if (
    typeof comment.body !== "string" ||
    !comment.body.startsWith(ANDROIDHARNESS_INBOX.heartbeatPrefix)
  ) {
    return null;
  }

  const commentId = positiveSafeInteger(comment.id, "comment id");
  const raw = comment.body.slice(ANDROIDHARNESS_INBOX.heartbeatPrefix.length);
  if (raw.length === 0 || raw.includes("\n") || raw.includes("\r")) {
    throw new TypeError("heartbeat must be a single-line JSON object");
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TypeError("heartbeat JSON is invalid");
  }

  return Object.freeze({
    commentId,
    author: ANDROIDHARNESS_INBOX.owner,
    createdAt: typeof comment.created_at === "string" ? comment.created_at : null,
    heartbeat: validateHeartbeat(parsed),
  });
}

/**
 * Parse heartbeat comments independently so one malformed heartbeat cannot
 * hide later valid heartbeats.
 */
export function parseHeartbeatComments(comments) {
  if (!Array.isArray(comments)) {
    throw new TypeError("comments must be an array");
  }

  const sorted = [...comments].sort((a, b) => {
    const left = Number.isSafeInteger(a?.id) ? a.id : 0;
    const right = Number.isSafeInteger(b?.id) ? b.id : 0;
    return left - right;
  });
  const seen = new Set();
  const heartbeats = [];
  const rejected = [];

  for (const comment of sorted) {
    if (!isRecord(comment) || comment.user?.login !== ANDROIDHARNESS_INBOX.owner) {
      continue;
    }
    if (
      typeof comment.body !== "string" ||
      !comment.body.startsWith(ANDROIDHARNESS_INBOX.heartbeatPrefix)
    ) {
      continue;
    }
    if (Number.isSafeInteger(comment.id) && seen.has(comment.id)) continue;
    if (Number.isSafeInteger(comment.id)) seen.add(comment.id);

    try {
      const heartbeat = parseHeartbeatComment(comment);
      if (heartbeat) heartbeats.push(heartbeat);
    } catch (error) {
      rejected.push({
        commentId: Number.isSafeInteger(comment.id) ? comment.id : null,
        reason: error instanceof TypeError ? error.message : "heartbeat rejected",
      });
    }
  }

  return { heartbeats, rejected };
}

/**
 * A sequence is only marked hourly-verified after at least two consecutive
 * runs from the same installation, with monotonic sequence IDs and one-hour
 * scheduled intervals. This checks reported evidence; it is not hardware
 * attestation and does not prove Android will wake under every power state.
 */
export function assessHourlyHeartbeatSequence(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    return { verified: false, reason: "TWO_OR_MORE_HEARTBEATS_REQUIRED" };
  }
  if (entries.some((entry) => !isRecord(entry) || !isRecord(entry.heartbeat))) {
    return { verified: false, reason: "INVALID_HEARTBEAT_SEQUENCE" };
  }

  const sorted = [...entries].sort((a, b) =>
    Date.parse(a.heartbeat.scheduledFor) - Date.parse(b.heartbeat.scheduledFor)
  );
  const first = sorted[0]?.heartbeat;
  if (!first) {
    return { verified: false, reason: "INVALID_HEARTBEAT_SEQUENCE" };
  }

  for (let index = 0; index < sorted.length; index += 1) {
    const current = sorted[index]?.heartbeat;
    try {
      validateHeartbeat(current);
    } catch {
      return { verified: false, reason: "INVALID_HEARTBEAT_SEQUENCE" };
    }
    if (
      current.instanceId !== first.instanceId ||
      current.intervalMinutes !== 60 ||
      current.status === "failed"
    ) {
      return { verified: false, reason: "INSTANCE_INTERVAL_OR_STATUS_MISMATCH" };
    }
    if (index > 0) {
      const previous = sorted[index - 1].heartbeat;
      const gap = Date.parse(current.scheduledFor) - Date.parse(previous.scheduledFor);
      const actualStartGap = Date.parse(current.startedAt) - Date.parse(previous.startedAt);
      if (
        current.sequence !== previous.sequence + 1 ||
        gap !== 60 * 60 * 1000 ||
        actualStartGap < 45 * 60 * 1000 ||
        actualStartGap > 75 * 60 * 1000
      ) {
        return { verified: false, reason: "NON_CONSECUTIVE_OR_NON_HOURLY_RUNS" };
      }
    }
  }

  return {
    verified: true,
    instanceId: first.instanceId,
    runs: sorted.length,
    firstScheduledFor: first.scheduledFor,
    latestScheduledFor: sorted[sorted.length - 1].heartbeat.scheduledFor,
    statuses: sorted.map((entry) => entry.heartbeat.status),
  };
}

/**
 * Parse one issue comment. Non-owner comments and ordinary owner discussion
 * are ignored. A malformed recognized owner command throws a safe TypeError.
 */
export function parseOwnerCommand(comment) {
  if (!isRecord(comment)) return null;
  if (comment.user?.login !== ANDROIDHARNESS_INBOX.owner) return null;
  if (
    typeof comment.body !== "string" ||
    !comment.body.startsWith(ANDROIDHARNESS_INBOX.commandPrefix)
  ) {
    return null;
  }

  const commentId = positiveSafeInteger(comment.id, "comment id");
  const raw = comment.body.slice(ANDROIDHARNESS_INBOX.commandPrefix.length);
  if (raw.length === 0 || raw.includes("\n") || raw.includes("\r")) {
    throw new TypeError("command must be a single-line JSON object");
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TypeError("command JSON is invalid");
  }
  if (!isRecord(parsed)) {
    throw new TypeError("command must be a JSON object");
  }

  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== "action") {
    throw new TypeError("command contains unsupported fields");
  }
  if (!ALLOWED_ACTIONS.has(parsed.action)) {
    throw new TypeError("command action is not allowlisted");
  }

  return Object.freeze({
    commentId,
    author: ANDROIDHARNESS_INBOX.owner,
    action: parsed.action,
    createdAt: typeof comment.created_at === "string" ? comment.created_at : null,
  });
}

/**
 * Parse all comments independently, preserving rejected command IDs so the
 * Harness can report them without allowing one malformed comment to block
 * valid later commands.
 */
export function parseCommandComments(comments) {
  if (!Array.isArray(comments)) {
    throw new TypeError("comments must be an array");
  }

  const sorted = [...comments].sort((a, b) => {
    const left = Number.isSafeInteger(a?.id) ? a.id : 0;
    const right = Number.isSafeInteger(b?.id) ? b.id : 0;
    return left - right;
  });

  const seen = new Set();
  const commands = [];
  const rejected = [];

  for (const comment of sorted) {
    if (!isRecord(comment) || comment.user?.login !== ANDROIDHARNESS_INBOX.owner) {
      continue;
    }
    if (
      typeof comment.body !== "string" ||
      !comment.body.startsWith(ANDROIDHARNESS_INBOX.commandPrefix)
    ) {
      continue;
    }

    if (Number.isSafeInteger(comment.id) && seen.has(comment.id)) continue;
    if (Number.isSafeInteger(comment.id)) seen.add(comment.id);

    try {
      const command = parseOwnerCommand(comment);
      if (command) commands.push(command);
    } catch (error) {
      rejected.push({
        commentId: Number.isSafeInteger(comment.id) ? comment.id : null,
        reason: error instanceof TypeError ? error.message : "command rejected",
      });
    }
  }

  return { commands, rejected };
}

/**
 * Fetch the public Issue #45 inbox. This deliberately sends no Authorization
 * header. The caller must durably process returned commands/rejections before
 * persisting nextAfterCommentId as its new cursor.
 */
export async function fetchInboxCommands({
  fetchImpl = globalThis.fetch,
  afterCommentId = null,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetch implementation is required");
  }
  if (afterCommentId !== null) {
    positiveSafeInteger(afterCommentId, "afterCommentId");
  }

  const allComments = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = githubUrl(
      "/issues/" + ANDROIDHARNESS_INBOX.issueNumber + "/comments?per_page=" +
      PAGE_SIZE + "&page=" + page,
    );

    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new Error("GitHub inbox request failed before an HTTP response.");
    }

    if (!response?.ok) {
      throw safeHttpError(response?.status ?? 0, "inbox request");
    }

    let comments;
    try {
      comments = await response.json();
    } catch {
      throw new Error("GitHub inbox response was not valid JSON.");
    }
    if (!Array.isArray(comments)) {
      throw new Error("GitHub inbox response had an invalid shape.");
    }

    allComments.push(...comments);
    if (comments.length < PAGE_SIZE) {
      const parsed = parseCommandComments(allComments);
      const parsedHeartbeats = parseHeartbeatComments(allComments);
      const lastSeenCommentId = allComments.reduce((latest, item) => {
        const id = item?.id;
        return Number.isSafeInteger(id) && id > latest ? id : latest;
      }, afterCommentId ?? 0);

      return {
        commands: parsed.commands.filter((item) =>
          afterCommentId === null || item.commentId > afterCommentId
        ),
        rejected: parsed.rejected.filter((item) =>
          item.commentId !== null &&
          (afterCommentId === null || item.commentId > afterCommentId)
        ),
        heartbeats: parsedHeartbeats.heartbeats.filter((item) =>
          afterCommentId === null || item.commentId > afterCommentId
        ),
        rejectedHeartbeats: parsedHeartbeats.rejected.filter((item) =>
          item.commentId !== null &&
          (afterCommentId === null || item.commentId > afterCommentId)
        ),
        hourlyAssessment: assessHourlyHeartbeatSequence(parsedHeartbeats.heartbeats),
        nextAfterCommentId: lastSeenCommentId > 0 ? lastSeenCommentId : null,
      };
    }
  }

  throw new Error("GitHub inbox pagination limit reached; refusing a partial result.");
}

/**
 * Build a fixed-format receipt. No free-form text is allowed, preventing
 * accidental disclosure of task output, local paths, or secrets.
 */
export function buildReceipt({ commandId, status, summaryCode }) {
  positiveSafeInteger(commandId, "commandId");
  if (!ALLOWED_RECEIPT_STATUSES.has(status)) {
    throw new TypeError("receipt status is not allowlisted");
  }
  if (!ALLOWED_SUMMARY_CODES.has(summaryCode)) {
    throw new TypeError("receipt summary code is not allowlisted");
  }

  return ANDROIDHARNESS_INBOX.receiptPrefix + JSON.stringify({
    commandCommentId: commandId,
    status,
    summaryCode,
  });
}

/**
 * Build a heartbeat comment from fixed allowlisted fields only.
 */
export function buildHeartbeatComment(heartbeat) {
  return ANDROIDHARNESS_INBOX.heartbeatPrefix +
    JSON.stringify(validateHeartbeat(heartbeat));
}

/**
 * Post a fixed-format comment using a token supplied by the Harness runtime.
 * The token is never persisted or copied into the returned result/errors.
 */
async function postFixedComment({
  fetchImpl,
  token,
  body,
  operation,
}) {
  if (typeof token !== "string" || token.trim() === "") {
    throw new Error("GITHUB_TOKEN is required to post an AndroidHarness " + operation + ".");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetch implementation is required");
  }

  let response;
  try {
    response = await fetchImpl(
      githubUrl("/issues/" + ANDROIDHARNESS_INBOX.issueNumber + "/comments"),
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
        },
        body: JSON.stringify({ body }),
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch {
    throw new Error("GitHub " + operation + " request failed before an HTTP response.");
  }

  if (response?.status !== 201) {
    throw safeHttpError(response?.status ?? 0, operation + " request");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("GitHub " + operation + " response was not valid JSON.");
  }
  const commentId = positiveSafeInteger(result?.id, operation + " comment id");
  return { commentId };
}

/**
 * Post one fixed-format receipt.
 */
export async function postReceipt({
  fetchImpl = globalThis.fetch,
  token,
  commandId,
  status,
  summaryCode,
}) {
  const body = buildReceipt({ commandId, status, summaryCode });
  return postFixedComment({ fetchImpl, token, body, operation: "receipt" });
}

/**
 * Post one fixed-format heartbeat after a scheduled local status + dry-run.
 */
export async function postHeartbeat({
  fetchImpl = globalThis.fetch,
  token,
  heartbeat,
}) {
  const body = buildHeartbeatComment(heartbeat);
  return postFixedComment({ fetchImpl, token, body, operation: "heartbeat" });
}
