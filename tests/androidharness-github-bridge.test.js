import test from "node:test";
import assert from "node:assert/strict";

const imported = await import("../src/androidharness-github-bridge.js").catch(() => ({}));
const {
  parseOwnerCommand,
  parseCommandComments,
  fetchInboxCommands,
  buildReceipt,
  postReceipt,
  validateHeartbeat,
  parseHeartbeatComment,
  parseHeartbeatComments,
  assessHourlyHeartbeatSequence,
  buildHeartbeatComment,
  postHeartbeat,
} = imported;

function requireFunction(fn, name) {
  assert.equal(typeof fn, "function", `expected ${name} export`);
}

function comment(id, login, body, overrides = {}) {
  return {
    id,
    user: { login },
    body,
    created_at: "2026-12-07T12:00:00Z",
    ...overrides,
  };
}

const ownerCommand = (action) => `/ah-v1 ${JSON.stringify({ action })}`;

test("parses one allowlisted command from the repository owner", () => {
  requireFunction(parseOwnerCommand, "parseOwnerCommand");
  const parsed = parseOwnerCommand(comment(123, "SalatTime", ownerCommand("dry_run")));
  assert.deepEqual(parsed, {
    commentId: 123,
    author: "SalatTime",
    action: "dry_run",
    createdAt: "2026-12-07T12:00:00Z",
  });
});

test("ignores non-owner comments and owner comments without the exact prefix", () => {
  requireFunction(parseOwnerCommand, "parseOwnerCommand");
  assert.equal(parseOwnerCommand(comment(1, "someone-else", ownerCommand("status"))), null);
  assert.equal(parseOwnerCommand(comment(2, "SalatTime", "please run tests")), null);
  assert.equal(parseOwnerCommand(comment(3, "SalatTime", "/AH-V1 {\"action\":\"status\"}")), null);
});

test("rejects malformed JSON, multiline commands, unknown keys, and unapproved actions", () => {
  requireFunction(parseOwnerCommand, "parseOwnerCommand");
  const invalid = [
    comment(1, "SalatTime", "/ah-v1 {bad-json}"),
    comment(2, "SalatTime", "/ah-v1 {\"action\":\"status\"}\nrun shell"),
    comment(3, "SalatTime", "/ah-v1 {\"action\":\"status\",\"command\":\"rm -rf\"}"),
    comment(4, "SalatTime", ownerCommand("execute_shell")),
    comment(5, "SalatTime", "/ah-v1 []"),
  ];
  for (const item of invalid) assert.throws(() => parseOwnerCommand(item));
});

test("collects valid commands and reports rejected owner commands without aborting the inbox", () => {
  requireFunction(parseCommandComments, "parseCommandComments");
  const result = parseCommandComments([
    comment(1, "another-user", ownerCommand("dry_run")),
    comment(2, "SalatTime", ownerCommand("status")),
    comment(3, "SalatTime", "/ah-v1 {broken"),
    comment(4, "SalatTime", ownerCommand("dry_run")),
  ]);
  assert.deepEqual(result.commands.map((item) => item.commentId), [2, 4]);
  assert.deepEqual(result.rejected.map((item) => item.commentId), [3]);
});

test("deduplicates comment IDs and sorts commands by GitHub comment ID", () => {
  requireFunction(parseCommandComments, "parseCommandComments");
  const result = parseCommandComments([
    comment(4, "SalatTime", ownerCommand("dry_run")),
    comment(2, "SalatTime", ownerCommand("status")),
    comment(4, "SalatTime", ownerCommand("status")),
  ]);
  assert.deepEqual(result.commands.map((item) => item.commentId), [2, 4]);
});

test("fetches public inbox pages and applies the after-comment cursor", async () => {
  requireFunction(fetchInboxCommands, "fetchInboxCommands");
  const urls = [];
  const fetchImpl = async (url, options) => {
    urls.push({ url: String(url), options });
    const page = Number(new URL(String(url)).searchParams.get("page"));
    const values = page === 1
      ? Array.from({ length: 100 }, (_, index) =>
          index === 98
            ? comment(index + 1, "SalatTime", "/ah-v1 {broken")
            : comment(index + 1, "SalatTime", ownerCommand("status"))
        )
      : [
          comment(101, "SalatTime", ownerCommand("dry_run")),
          comment(102, "SalatTime", "/ah-v1 {still-broken"),
          comment(103, "someone-else", ownerCommand("status")),
        ];
    return new Response(JSON.stringify(values), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await fetchInboxCommands({ fetchImpl, afterCommentId: 100 });
  assert.deepEqual(result.commands.map((item) => item.commentId), [101]);
  assert.deepEqual(result.rejected.map((item) => item.commentId), [102]);
  assert.equal(result.rejected.some((item) => item.commentId === 99), false);
  assert.equal(result.nextAfterCommentId, 103);
  assert.deepEqual(result.hourlyAssessment, {
    verified: false,
    reason: "TWO_OR_MORE_HEARTBEATS_REQUIRED",
  });
  assert.equal(urls.length, 2);
  assert.ok(urls.every((item) => item.options.method === "GET"));
  assert.ok(urls.every((item) => !("authorization" in item.options.headers)));
});

test("stops pagination when the issue comment page is not full", async () => {
  requireFunction(fetchInboxCommands, "fetchInboxCommands");
  let calls = 0;
  const result = await fetchInboxCommands({
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify([
        comment(9, "SalatTime", ownerCommand("status")),
      ]), { status: 200 });
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.commands.length, 1);
});

test("sanitizes GitHub HTTP errors and never exposes response bodies", async () => {
  requireFunction(fetchInboxCommands, "fetchInboxCommands");
  await assert.rejects(
    () => fetchInboxCommands({
      fetchImpl: async () => new Response("secret-looking-body", { status: 403 }),
    }),
    (error) => {
      assert.match(error.message, /HTTP 403/);
      assert.doesNotMatch(error.message, /secret-looking-body/);
      return true;
    },
  );
});

test("builds a constrained receipt without arbitrary text", () => {
  requireFunction(buildReceipt, "buildReceipt");
  const receipt = buildReceipt({
    commandId: 123,
    status: "completed",
    summaryCode: "DRY_RUN_READY",
  });
  assert.equal(receipt, "/ah-receipt-v1 {\"commandCommentId\":123,\"status\":\"completed\",\"summaryCode\":\"DRY_RUN_READY\"}");
  assert.throws(() => buildReceipt({
    commandId: 123,
    status: "completed",
    summaryCode: "paste token here",
  }));
});

test("rejects invalid receipt statuses, IDs, and summary codes", () => {
  requireFunction(buildReceipt, "buildReceipt");
  assert.throws(() => buildReceipt({
    commandId: 0, status: "completed", summaryCode: "DRY_RUN_READY",
  }));
  assert.throws(() => buildReceipt({
    commandId: 123, status: "running arbitrary command", summaryCode: "DRY_RUN_READY",
  }));
  assert.throws(() => buildReceipt({
    commandId: 123, status: "completed", summaryCode: "UNKNOWN_CODE",
  }));
});

test("posts a receipt only with a caller-supplied token and does not leak it", async () => {
  requireFunction(postReceipt, "postReceipt");
  const token = "ghp_TEST_SECRET_MUST_NOT_LEAK";
  let request;
  const result = await postReceipt({
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(JSON.stringify({ id: 987 }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    },
    token,
    commandId: 123,
    status: "received",
    summaryCode: "DRY_RUN_READY",
  });
  assert.deepEqual(result, { commentId: 987 });
  assert.equal(request.options.headers.authorization, `Bearer ${token}`);
  assert.doesNotMatch(JSON.stringify(result), /TEST_SECRET/);
});

test("requires a token before attempting to post a receipt", async () => {
  requireFunction(postReceipt, "postReceipt");
  let called = false;
  await assert.rejects(
    () => postReceipt({
      fetchImpl: async () => { called = true; },
      token: "",
      commandId: 123,
      status: "received",
      summaryCode: "DRY_RUN_READY",
    }),
    /GITHUB_TOKEN is required/,
  );
  assert.equal(called, false);
});

test("sanitizes ACK HTTP failures", async () => {
  requireFunction(postReceipt, "postReceipt");
  const token = "ghp_TEST_SECRET_MUST_NOT_LEAK";
  await assert.rejects(
    () => postReceipt({
      fetchImpl: async () => new Response(token, { status: 401 }),
      token,
      commandId: 123,
      status: "received",
      summaryCode: "DRY_RUN_READY",
    }),
    (error) => {
      assert.match(error.message, /HTTP 401/);
      assert.doesNotMatch(error.message, /ghp_TEST_SECRET/);
      return true;
    },
  );
});


test("bridge CLI validates poll syntax without making an HTTP call", async () => {
  const { spawnSync } = await import("node:child_process");
  const { resolve, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const script = resolve(root, "scripts/androidharness-github-bridge.mjs");
  const result = spawnSync(process.execPath, [script, "poll", "--bad-flag"], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});

test("bridge CLI requires exactly three ACK arguments and does not accept arbitrary text", async () => {
  const { spawnSync } = await import("node:child_process");
  const { resolve, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const script = resolve(root, "scripts/androidharness-github-bridge.mjs");
  const result = spawnSync(process.execPath, [script, "ack", "123", "completed", "anything-user-wants"], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
    env: { ...process.env, GITHUB_TOKEN: "test-only-not-a-real-token" },
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /summary code is not allowlisted/);
  assert.doesNotMatch(result.stderr, /test-only-not-a-real-token/);
});


const heartbeatPrefix = "/ah-heartbeat-v1 ";
const fixedInstanceId = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
function heartbeatPayload(sequence, scheduledFor) {
  const scheduled = Date.parse(scheduledFor);
  return {
    instanceId: fixedInstanceId,
    runId: sequence === 1
      ? "6ba7b811-9dad-41d1-80b4-00c04fd430c8"
      : "6ba7b812-9dad-41d1-80b4-00c04fd430c8",
    sequence,
    scheduler: "work_manager",
    intervalMinutes: 60,
    scheduledFor,
    startedAt: new Date(scheduled + 15_000).toISOString(),
    completedAt: new Date(scheduled + 45_000).toISOString(),
    nextScheduledAt: new Date(scheduled + 60 * 60 * 1000).toISOString(),
    status: "completed",
    summaryCode: "DRY_RUN_READY",
    checks: ["status", "dry_run"],
  };
}

test("validates and serializes a bounded hourly heartbeat", () => {
  requireFunction(validateHeartbeat, "validateHeartbeat");
  requireFunction(buildHeartbeatComment, "buildHeartbeatComment");
  const heartbeat = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");
  assert.deepEqual(validateHeartbeat(heartbeat), heartbeat);
  assert.equal(
    buildHeartbeatComment(heartbeat),
    heartbeatPrefix + JSON.stringify(heartbeat),
  );
});

test("rejects heartbeats with unsupported fields, cadence, timestamps, or checks", () => {
  requireFunction(validateHeartbeat, "validateHeartbeat");
  const valid = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");

  assert.throws(() => validateHeartbeat({ ...valid, rawLog: "not allowed" }));
  assert.throws(() => validateHeartbeat({ ...valid, intervalMinutes: 15 }));
  assert.throws(() => validateHeartbeat({
    ...valid,
    nextScheduledAt: "2026-12-08T08:59:00.000Z",
  }));
  assert.throws(() => validateHeartbeat({
    ...valid,
    checks: ["status", "shell"],
  }));
  assert.throws(() => validateHeartbeat({
    ...valid,
    completedAt: "2026-12-08T07:59:00.000Z",
  }));
});

test("parses owner heartbeat comments and rejects malformed heartbeat comments", () => {
  requireFunction(parseHeartbeatComment, "parseHeartbeatComment");
  requireFunction(parseHeartbeatComments, "parseHeartbeatComments");
  const valid = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");
  const result = parseHeartbeatComments([
    comment(10, "other-user", heartbeatPrefix + JSON.stringify(valid)),
    comment(11, "SalatTime", heartbeatPrefix + "{invalid"),
    comment(12, "SalatTime", heartbeatPrefix + JSON.stringify(valid)),
  ]);
  assert.deepEqual(result.heartbeats.map((entry) => entry.commentId), [12]);
  assert.deepEqual(result.rejected.map((entry) => entry.commentId), [11]);
  assert.equal(
    parseHeartbeatComment(comment(13, "SalatTime", "/ah-v1 {\"action\":\"status\"}")),
    null,
  );
});

test("assesses two consecutive hourly heartbeats from one installation", () => {
  requireFunction(assessHourlyHeartbeatSequence, "assessHourlyHeartbeatSequence");
  const first = parseHeartbeatComment(comment(
    20,
    "SalatTime",
    heartbeatPrefix + JSON.stringify(heartbeatPayload(1, "2026-12-08T08:00:00.000Z")),
  ));
  const second = parseHeartbeatComment(comment(
    21,
    "SalatTime",
    heartbeatPrefix + JSON.stringify(heartbeatPayload(2, "2026-12-08T09:00:00.000Z")),
  ));
  const result = assessHourlyHeartbeatSequence([second, first]);
  assert.equal(result.verified, true);
  assert.equal(result.runs, 2);
  assert.equal(result.instanceId, fixedInstanceId);
});

test("does not verify hourly cadence when a sequence is skipped or a run is two hours late", () => {
  requireFunction(assessHourlyHeartbeatSequence, "assessHourlyHeartbeatSequence");
  const first = parseHeartbeatComment(comment(
    30,
    "SalatTime",
    heartbeatPrefix + JSON.stringify(heartbeatPayload(1, "2026-12-08T08:00:00.000Z")),
  ));
  const skipped = parseHeartbeatComment(comment(
    31,
    "SalatTime",
    heartbeatPrefix + JSON.stringify(heartbeatPayload(3, "2026-12-08T09:00:00.000Z")),
  ));
  const late = parseHeartbeatComment(comment(
    32,
    "SalatTime",
    heartbeatPrefix + JSON.stringify(heartbeatPayload(2, "2026-12-08T10:00:00.000Z")),
  ));
  assert.deepEqual(
    assessHourlyHeartbeatSequence([first, skipped]),
    { verified: false, reason: "NON_CONSECUTIVE_OR_NON_HOURLY_RUNS" },
  );
  assert.deepEqual(
    assessHourlyHeartbeatSequence([first, late]),
    { verified: false, reason: "NON_CONSECUTIVE_OR_NON_HOURLY_RUNS" },
  );
});

test("posts a heartbeat only with the supplied token and never returns it", async () => {
  requireFunction(postHeartbeat, "postHeartbeat");
  const token = "ghp_HEARTBEAT_TEST_SECRET_MUST_NOT_LEAK";
  let request;
  const heartbeat = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");
  const result = await postHeartbeat({
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(JSON.stringify({ id: 1987 }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    },
    token,
    heartbeat,
  });
  assert.deepEqual(result, { commentId: 1987 });
  assert.equal(
    JSON.parse(request.options.body).body,
    heartbeatPrefix + JSON.stringify(heartbeat),
  );
  assert.equal(request.options.headers.authorization, "Bearer " + token);
  assert.doesNotMatch(JSON.stringify(result), /HEARTBEAT_TEST_SECRET/);
});

test("requires a token before posting a heartbeat", async () => {
  requireFunction(postHeartbeat, "postHeartbeat");
  let called = false;
  await assert.rejects(
    () => postHeartbeat({
      fetchImpl: async () => { called = true; },
      token: "",
      heartbeat: heartbeatPayload(1, "2026-12-08T08:00:00.000Z"),
    }),
    /GITHUB_TOKEN is required/,
  );
  assert.equal(called, false);
});

test("inbox polling returns validated heartbeat events without consuming them as commands", async () => {
  requireFunction(fetchInboxCommands, "fetchInboxCommands");
  const heartbeat = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");
  const result = await fetchInboxCommands({
    afterCommentId: 40,
    fetchImpl: async () => new Response(JSON.stringify([
      comment(41, "SalatTime", heartbeatPrefix + JSON.stringify(heartbeat)),
    ]), { status: 200 }),
  });
  assert.equal(result.commands.length, 0);
  assert.deepEqual(result.heartbeats.map((entry) => entry.commentId), [41]);
  assert.equal(result.nextAfterCommentId, 41);
});

test("heartbeat CLI rejects an invalid payload before any network request", async () => {
  const { spawnSync } = await import("node:child_process");
  const { resolve, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const script = resolve(root, "scripts/androidharness-github-bridge.mjs");
  const result = spawnSync(process.execPath, [script, "heartbeat", '{"not":"a heartbeat"}'], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
    env: { ...process.env, GITHUB_TOKEN: "" , GH_TOKEN: "" },
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /heartbeat contains missing or unsupported fields/);
});


test("does not verify hourly cadence when actual execution starts drift beyond the allowed window", () => {
  requireFunction(assessHourlyHeartbeatSequence, "assessHourlyHeartbeatSequence");
  const firstPayload = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");
  const secondPayload = heartbeatPayload(2, "2026-12-08T09:00:00.000Z");
  secondPayload.startedAt = "2026-12-08T09:20:15.000Z";
  secondPayload.completedAt = "2026-12-08T09:21:00.000Z";
  const first = parseHeartbeatComment(comment(
    40, "SalatTime", heartbeatPrefix + JSON.stringify(firstPayload),
  ));
  const second = parseHeartbeatComment(comment(
    41, "SalatTime", heartbeatPrefix + JSON.stringify(secondPayload),
  ));
  assert.deepEqual(
    assessHourlyHeartbeatSequence([first, second]),
    { verified: false, reason: "NON_CONSECUTIVE_OR_NON_HOURLY_RUNS" },
  );
});


test("accepts a safely blocked cycle as evidence that the hourly scheduler ran", () => {
  requireFunction(assessHourlyHeartbeatSequence, "assessHourlyHeartbeatSequence");
  const firstPayload = heartbeatPayload(1, "2026-12-08T08:00:00.000Z");
  firstPayload.status = "blocked";
  firstPayload.summaryCode = "QUOTA_EXHAUSTED";
  const secondPayload = heartbeatPayload(2, "2026-12-08T09:00:00.000Z");
  secondPayload.status = "blocked";
  secondPayload.summaryCode = "QUOTA_EXHAUSTED";
  const first = parseHeartbeatComment(comment(
    50, "SalatTime", heartbeatPrefix + JSON.stringify(firstPayload),
  ));
  const second = parseHeartbeatComment(comment(
    51, "SalatTime", heartbeatPrefix + JSON.stringify(secondPayload),
  ));
  const result = assessHourlyHeartbeatSequence([first, second]);
  assert.equal(result.verified, true);
  assert.deepEqual(result.statuses, ["blocked", "blocked"]);
});
