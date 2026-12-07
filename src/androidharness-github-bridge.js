/**
 * Restricted GitHub inbox/receipt bridge for AndroidHarness.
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

function positiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${label} must be a positive safe integer`);
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function githubUrl(path) {
  return `${GITHUB_API}/repos/${ANDROIDHARNESS_INBOX.owner}/${ANDROIDHARNESS_INBOX.repository}${path}`;
}

function safeHttpError(status, operation) {
  return new Error(`GitHub ${operation} failed (HTTP ${status}).`);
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
      `/issues/${ANDROIDHARNESS_INBOX.issueNumber}/comments?per_page=${PAGE_SIZE}&page=${page}`,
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
 * Post one fixed-format receipt using a token supplied by the Harness runtime.
 * The token is never persisted or copied into the returned result/errors.
 */
export async function postReceipt({
  fetchImpl = globalThis.fetch,
  token,
  commandId,
  status,
  summaryCode,
}) {
  if (typeof token !== "string" || token.trim() === "") {
    throw new Error("GITHUB_TOKEN is required to post an AndroidHarness receipt.");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetch implementation is required");
  }

  const body = buildReceipt({ commandId, status, summaryCode });
  let response;
  try {
    response = await fetchImpl(
      githubUrl(`/issues/${ANDROIDHARNESS_INBOX.issueNumber}/comments`),
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
        },
        body: JSON.stringify({ body }),
        signal: AbortSignal.timeout(10_000),
      },
    );
  } catch {
    throw new Error("GitHub receipt request failed before an HTTP response.");
  }

  if (response?.status !== 201) {
    throw safeHttpError(response?.status ?? 0, "receipt request");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("GitHub receipt response was not valid JSON.");
  }
  const commentId = positiveSafeInteger(result?.id, "receipt comment id");
  return { commentId };
}
