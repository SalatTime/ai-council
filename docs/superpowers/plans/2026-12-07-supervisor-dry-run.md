# AndroidHarness Supervisor Dry-Run Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add a deterministic, read-only supervisor planner that demonstrates safe parallel task selection and fail-closed free-quota behavior without dispatching agents or changing project state.

**Architecture:** A pure Node.js module receives an explicit immutable snapshot and returns a proposed action plan. A CLI reads a supplied JSON snapshot and prints the plan. Neither path performs network, filesystem writes, provider inference, Git operations, nor worker dispatch.

**Tech Stack:** Node.js ESM, built-in `node:test`, built-in `node:assert/strict`.

**Spec:** `docs/superpowers/specs/2026-12-07-androidharness-copilot-control-plane-design.md` (in parent PR #46).

## Global Constraints

- Free-only; unknown, stale, exhausted, or unsafe billing state blocks that engine.
- No paid fallback, credit purchase, auto-recharge, overage, provider activation, or inference.
- No dispatch, Git write, issue/PR mutation, merge, deployment, migration, or remote data mutation.
- Parallelize read-only tasks; allow at most one implementation writer in a cycle.
- Never re-dispatch a task whose previous dispatch is running or has an ambiguous outcome.
- Keep all changes on this isolated branch and all PRs Draft.
- No new dependencies.

## Review Focus

- Missing or malformed engine quota evidence must block dispatch.
- Expired evidence and zero counters must block even when the quota label says available.
- Unknown/running prior dispatch must never be retried blindly.
- Overlapping file scopes and active writer leases must block implementation.
- Parallel read-only tasks must not be accidentally serialized by the one-writer rule.

---

### Task 1: Specify behavior with failing tests

**Files:**
- Create: `tests/supervisor-dry-run.test.js`
- Test target: `src/supervisor-dry-run.js`

**Interface:**
- `planSupervisorDryRun(snapshot, options?) -> { mode, actions, blocked, summary }`
- `snapshot.now`: ISO-8601 timestamp supplied by the caller; there is no implicit clock.
- `snapshot.currentEpoch`: non-negative safe integer.
- `snapshot.engines`: map of engine ID to free-status, quota evidence, and billing evidence.
- `snapshot.tasks`: tasks with `id`, `kind`, `engineId`, `dependsOn`, and `ownedPaths`.
- `snapshot.completedTaskIds`: task IDs already reconciled as complete.
- `snapshot.dispatchLedger`: prior task dispatch records with `status` and `epoch`.
- `snapshot.activeLeases`: writer leases with `ownedPaths` and `expiresAt`.
- Supported task kinds: `analysis`, `review`, `test` (read-only); `implementation` (writer).
- Supported quota evidence sources: `provider_dashboard`, `provider_api`, `documented_limit_with_local_counter`.
- Free dispatch eligibility requires `freeStatus: VERIFIED_FREE`, `quota.state: available`, fresh evidence, positive request/unit balances, and explicit no-paid-path billing flags.

- [ ] Add tests for parallel dispatch of independent read-only tasks on verified-free engines.
- [ ] Add tests that unknown, exhausted, expired, malformed, zero-balance, and billing-unsafe engine states do not create dispatch actions.
- [ ] Add tests that running or unknown prior dispatches become reconciliation blockers, not retry actions.
- [ ] Add tests that a live writer lease blocks overlapping implementation paths.
- [ ] Add tests that only one implementation task is proposed per cycle, while independent read-only tasks may still be proposed.
- [ ] Add tests that stale-epoch results/dispatch records cannot be accepted as current.
- [ ] Add tests for unmet dependencies and invalid/duplicate task IDs.

**Verification:** Node's test workflow on the test-only commit must fail because the planned behavior is not implemented; the failure must be assertion-level and must not be an import or syntax error.

### Task 2: Implement the pure planner

**Files:**
- Create: `src/supervisor-dry-run.js`

**Interface:**
- Export `planSupervisorDryRun(snapshot, options = {})`.
- Return a JSON-serializable object with `mode: "DRY_RUN"`, `actions: []`, `blocked: []`, and `summary`.
- Each proposed action is descriptive only: `{ type: "WOULD_DISPATCH", taskId, engineId, parallelGroup, reason }`.
- Block reasons must be stable machine-readable codes, including `QUOTA_UNKNOWN`, `QUOTA_EXHAUSTED`, `QUOTA_EVIDENCE_STALE`, `BILLING_UNSAFE`, `DISPATCH_RECONCILIATION_REQUIRED`, `DEPENDENCY_INCOMPLETE`, `WRITER_LEASE_ACTIVE`, `WRITER_ALREADY_SELECTED`, and `STALE_EPOCH`.
- No I/O imports, fetch, timers, process mutation, or environment reads.

- [ ] Implement strict snapshot validation.
- [ ] Implement fresh-free-quota and no-paid-path eligibility checks.
- [ ] Implement dependency and dispatch-ledger reconciliation.
- [ ] Implement safe file-path overlap detection using path-segment boundaries.
- [ ] Group eligible read-only actions for parallel execution.
- [ ] Select at most one implementation writer when no live overlapping lease exists.
- [ ] Ensure the function is deterministic for identical inputs.

**Verification:** Run `node --test tests/supervisor-dry-run.test.js` and then `npm test` in CI.

### Task 3: Add a safe CLI and example snapshot

**Files:**
- Create: `scripts/supervisor-dry-run.mjs`
- Create: `fixtures/supervisor-dry-run.json`
- Modify: `package.json`

**Interface:**
- CLI invocation: `node scripts/supervisor-dry-run.mjs <snapshot.json>`.
- Exactly one explicit input path is required; the CLI reads that JSON and prints the planner result to stdout.
- It never writes files, accesses the network, or dispatches work.
- Add `npm run supervisor:dry-run` targeting the checked-in fixture.
- Add syntax checks for both new JS files to `npm run check`.

- [ ] Add fixture with two parallel read-only tasks, one implementation task, one quota-exhausted engine, and a pending/ambiguous dispatch.
- [ ] Add CLI with argument validation, JSON parsing errors, and non-zero exit on invalid input.
- [ ] Update package scripts only; add no dependencies.
- [ ] Verify the CLI output identifies itself as DRY_RUN and contains no real dispatch claims.

**Verification:** `npm run check`, `npm test`, and `npm run supervisor:dry-run` in CI.

### Task 4: Document the dry-run boundary and handoff

**Files:**
- Create: `docs/ANDROIDHARNESS_DRY_RUN_AR.md`

- [ ] Document the input snapshot contract, stable block reasons, and sample command.
- [ ] State clearly that this is a simulation, not AndroidHarness connectivity, hourly scheduling, agent dispatch, or quota verification.
- [ ] Link Issue #45, PR #46, and the design specification.
- [ ] Record follow-up blockers: AndroidHarness handshake, write-boundary protection, durable coordinator choice, and verified provider account quotas.

**Verification:** Review the final diff and verify the documentation does not imply that the device controller or real agents are connected.

### Task 5: Whole-branch verification

- [ ] Fetch the actual PR diff and inspect every changed file.
- [ ] Verify GitHub Actions on Node 22 and 24 for the full test and syntax checks.
- [ ] Run the dry-run CLI workflow and inspect its actual output.
- [ ] Confirm no provider or model was called, no worker was launched, and no secret/billing/cloud/production operation occurred.
- [ ] Keep PR Draft and target the architecture PR branch until the design is integrated; do not merge or retarget existing PRs.

## Rulings

- Use a pure snapshot planner as the first executable slice because no authenticated AndroidHarness runtime is available in this session and live quota/account state cannot be verified here. This keeps the work testable without creating an imitation connection.
- The one-writer rule applies to implementation tasks only. Independent read-only analysis/review/test tasks may be planned together.
- A timer passing is never evidence of quota renewal; only a new authoritative available snapshot can make a task eligible.
