import test from "node:test";
import assert from "node:assert/strict";

const imported = await import("../src/androidharness-github-bridge.js").catch(() => ({}));
const {
  parseOwnerCommand,
  parseCommandComments,
  fetchInboxCommands,
  buildReceipt,
  postReceipt,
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
