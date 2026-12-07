# AndroidHarness GitHub Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Provide AndroidHarness with a real, low-risk GitHub polling and receipt interface using the existing coordination Issue #45.

**Architecture:** A Node.js ESM CLI reads public comments on one fixed GitHub issue, accepts only one-line commands authored by the repository owner, and emits a restricted JSON command list. A separate ACK mode posts fixed-format receipts using a GitHub token supplied only through the process environment. The bridge never executes commands or launches agents.

**Tech Stack:** Node.js built-in fetch, node:test, GitHub Issues REST API.

**Spec:** docs/superpowers/specs/2026-12-07-androidharness-copilot-control-plane-design.md in parent PR #46.

## Global Constraints

- The only inbox is SalatTime/ai-council#45.
- Only comments authored by SalatTime and beginning exactly with /ah-v1 are considered commands.
- Supported actions are status and dry_run; arbitrary shell, code, model prompts, deployment, and provider dispatch are rejected.
- GitHub public GET requests require no token; ACK POST requests require GITHUB_TOKEN from the process environment.
- Never print, persist, or include the token in errors or receipts.
- No provider inference, OpenHands launch, Copilot Cloud Agent, paid fallback, or quota bypass.
- The receiver must persist processed comment IDs locally and deduplicate before doing anything.
- All changes remain on an isolated branch and Draft PR; no merge, deployment, or secret change.

## Review Focus

- Non-owner comments and owner comments without the command prefix are ignored.
- Malformed JSON and unknown keys/actions are rejected, not partially interpreted.
- Polling paginates safely and supports a numeric after-comment cursor.
- Missing/invalid GitHub token blocks ACK without printing credentials.
- Receipts accept only allowlisted status and summary codes.
- No command can smuggle a shell string or arbitrary model prompt into the result.

---

### Task 1: Test the inbox protocol

**Files:**
- Create: tests/androidharness-github-bridge.test.js
- Target: src/androidharness-github-bridge.js

**Interface:**
- parseOwnerCommand(comment, options?) -> command or null
- parseCommandComments(comments, options?) -> commands[]
- fetchInboxCommands({ fetchImpl, afterCommentId? }) -> commands[]
- buildReceipt({ commandId, status, summaryCode }) -> string
- postReceipt({ fetchImpl, token, commandId, status, summaryCode }) -> { commentId }

- [x] Test owner-only parsing and exact prefix.
- [x] Test schema/action allowlist and reject unknown keys, malformed JSON, and free-form commands.
- [x] Test pagination and cursor filtering with injected fetch.
- [x] Test safe ACK generation, status/summary allowlists, missing token, and sanitized HTTP errors.
- [x] Test command IDs are GitHub comment IDs and duplicate results are deduplicated.

**Verification:** CI should fail on assertion failures for missing exports, not import/syntax errors.

### Task 2: Implement bridge module and CLI

**Files:**
- Create: src/androidharness-github-bridge.js
- Create: scripts/androidharness-github-bridge.mjs

- [x] Implement the pure parser and safe allowlists.
- [x] Implement paginated public GET against Issue #45.
- [x] Implement ACK POST with an environment-only token and fixed-format receipt.
- [x] Add CLI modes poll [--after COMMENT_ID] and ack COMMENT_ID STATUS SUMMARY_CODE.
- [x] Ensure no shell execution, inference, or arbitrary command handling exists.

**Verification:** node --test tests/androidharness-github-bridge.test.js.

### Task 3: Integrate package scripts and documentation

**Files:**
- Modify: package.json
- Create: docs/ANDROIDHARNESS_GITHUB_BRIDGE_AR.md
- Modify: docs/superpowers/plans/2026-12-07-androidharness-github-bridge.md

- [x] Add npm run androidharness:poll.
- [x] Add syntax checks for the bridge module and CLI.
- [x] Document polling, local cursor persistence responsibilities, and ACK token injection without storing credentials.
- [x] Clearly state the bridge does not install itself into AndroidHarness, create WorkManager scheduling, or dispatch workers.
- [x] Document exact command and receipt formats for the Harness adapter.

**Verification:** full CI on Node 22 and 24 plus a dry-run poll against GitHub's public issue API without an auth token. ACK tests use injected fetch only.

### Task 4: Handoff and whole-branch review

- [x] Post the protocol format on Issue #45.
- [x] Fetch and inspect every changed file in the PR.
- [x] Confirm no secret, provider API, arbitrary shell, external agent launch, or production path was added.
- [x] Keep the PR Draft and stacked on PR #47.
- [ ] Wait for AndroidHarness to poll and acknowledge; do not claim the device is connected until its receipt appears from the actual Harness identity.

## Rulings

- Use GitHub Issue #45 as the single inbox because the AndroidHarness runtime source is not present in this repository and no direct Android device connector is exposed in this session.
- Only status and dry_run are enabled initially. Real worker dispatch is deferred until AndroidHarness is connected, the write gate exists, and each model free quota/billing state is positively verified.
- GitHub owner identity plus a strict command allowlist is the trust boundary for this initial handoff; it is not a replacement for a signed GitHub App or a production-grade authenticated service.


## Execution evidence — 2026-12-07

- TDD test-only commit: `0acd159a4ce93db19f31dd2059e4d6fe36c32724`; CI showed assertion-level failures for missing exports on Node 22 and 24, not syntax/import errors.
- Bridge implementation, CLI, tests, package scripts, CI poll step, and Arabic integration guide are committed on the isolated feature branch.
- Verified CI run before the final documentation cursor example update: [47846174054](https://github.com/SalatTime/ai-council/actions/runs/47846174054).
- Node 22: 252 tests passed, 0 failed; syntax check passed; local supervisor dry-run passed; public GitHub inbox polling passed; 47 SQLite quota tests passed; concurrency test passed.
- Node 24: 252 tests passed, 0 failed; syntax check passed; local supervisor dry-run passed; public GitHub inbox polling passed; 47 SQLite quota tests passed; concurrency test passed.
- The CI poll output retrieved owner command comment `7485679031` with action `status` and no rejected commands.
- A second status command, comment `7485742339`, was posted after the documented Harness handoff instructions. A subsequent run is expected to pick it up.
- Issue #45 still has no receipt authored by AndroidHarness. GitHub polling was performed by GitHub Actions, not by the Android device.
- No local Harness source code was available to install the bridge into; no Android device connection, WorkManager schedule, model invocation, provider call, or agent dispatch was performed.
- No credential, secret, billing setting, Cloudflare resource, production data, deployment, migration, merge, or main-branch change occurred.
