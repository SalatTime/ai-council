import {
  fetchInboxCommands,
  postReceipt,
  postHeartbeat,
} from "../src/androidharness-github-bridge.js";

const USAGE = [
  "Usage:",
  "  node scripts/androidharness-github-bridge.mjs poll [--after COMMENT_ID]",
  "  GITHUB_TOKEN=<local-token> node scripts/androidharness-github-bridge.mjs ack COMMENT_ID STATUS SUMMARY_CODE",
  "  GITHUB_TOKEN=<local-token> node scripts/androidharness-github-bridge.mjs heartbeat '<JSON_PAYLOAD>'",
].join("\n");

function fail(message, status = 1) {
  console.error(message);
  process.exitCode = status;
}

const args = process.argv.slice(2);

if (args[0] === "poll") {
  let afterCommentId = null;
  if (args.length === 3 && args[1] === "--after" && /^\d+$/.test(args[2])) {
    afterCommentId = Number(args[2]);
  } else if (args.length !== 1) {
    fail(USAGE, 2);
  }

  if (process.exitCode !== 2) {
    try {
      const inbox = await fetchInboxCommands({ afterCommentId });
      process.stdout.write(JSON.stringify({
        protocol: "androidharness-github-bridge-v1",
        inboxIssue: 45,
        readOnly: true,
        ...inbox,
      }, null, 2) + "\n");
    } catch (error) {
      fail(error instanceof Error ? error.message : "Inbox polling failed.");
    }
  }
} else if (args[0] === "ack") {
  const commandId = Number(args[1]);
  if (
    args.length !== 4 ||
    !/^\d+$/.test(args[1]) ||
    !Number.isSafeInteger(commandId) ||
    commandId <= 0
  ) {
    fail(USAGE, 2);
  } else {
    try {
      const receipt = await postReceipt({
        token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
        commandId,
        status: args[2],
        summaryCode: args[3],
      });
      process.stdout.write(JSON.stringify({
        protocol: "androidharness-github-bridge-v1",
        receiptPosted: true,
        ...receipt,
      }) + "\n");
    } catch (error) {
      fail(error instanceof Error ? error.message : "Receipt posting failed.");
    }
  }
} else if (args[0] === "heartbeat") {
  if (args.length !== 2) {
    fail(USAGE, 2);
  } else {
    try {
      const heartbeat = JSON.parse(args[1]);
      const posted = await postHeartbeat({
        token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
        heartbeat,
      });
      process.stdout.write(JSON.stringify({
        protocol: "androidharness-heartbeat-v1",
        heartbeatPosted: true,
        ...posted,
      }) + "\n");
    } catch (error) {
      fail(error instanceof Error ? error.message : "Heartbeat posting failed.");
    }
  }
} else {
  fail(USAGE, 2);
}
