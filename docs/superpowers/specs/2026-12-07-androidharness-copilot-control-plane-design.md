# AI Council — AndroidHarness + Copilot Control Plane Design

**Date:** 2026-12-07  
**Status:** Architecture proposal; no runtime activation  
**Related handoff:** [Issue #45](https://github.com/SalatTime/ai-council/issues/45)  
**Related Android path:** Draft PR #30 (AndCode documentation)  
**Owner policy:** Free-only, fail-closed, Draft-PR-only

## 1. Decision summary

Make **AndroidHarness a first-class operational co-controller** of the AI Council project. It is responsible for initiating the hourly supervision cycle, delegating work, collecting evidence, reviewing outcomes, and selecting the next task. It is not merely a dashboard.

There must still be **one deterministic project-control state machine and one elected writer at a time**. AndroidHarness is the primary human-owned control surface and hourly cycle initiator; a durable cloud control plane stores the canonical execution state and recovers work when Android is offline, force-stopped, or restarted. Neither a chat session nor an LLM is the source of truth.

The council has multiple independent workers and reviewers, but no competing autonomous supervisors.

## 2. Goals

- Hourly, best-effort background supervision without requiring a repeated owner prompt.
- Parallel task analysis, research, testing, and read-only review.
- Isolated implementation tasks with non-overlapping file ownership.
- Evidence-based review before the next task is dispatched.
- Automatic pause on exhausted, expired, uncertain, or unsafe free quota; automatic resumption only after positive verification of renewed free allowance.
- Durable recovery across Android process death and device reboot.
- Clear roles for OpenHands, OpenCode/MECE, GitHub Copilot, GitHub, and the Cloudflare control plane.
- Full auditability through task IDs, commit SHAs, Draft PRs, CI runs, and immutable event records.

## 3. Non-goals and hard boundaries

This design does not authorize or perform provider activation, model inference, paid fallback, overage, credit purchase, auto-recharge, billing changes, repository administration changes, deployment, migrations, production access, or merges.

No secrets, API keys, access tokens, device IDs, or private account data belong in Git, Android logs, task prompts, PR descriptions, or public issues.

All implementation changes remain on isolated branches and Draft PRs. No direct push to `main`.

The current repository has `main` without branch protection. This is a **write-permission blocker**: do not grant a general-purpose coding agent repository write access until the write boundary is technically constrained. Preferred options are a patch/artifact handoff accepted by a narrow GitHub write gate, or enforceable branch protections and narrowly scoped credentials. A prompt saying “do not push to main” is not a security boundary.

## 4. Component responsibilities

| Component | Council role | Allowed responsibility |
|---|---|---|
| **AndroidHarness** | Primary operational co-controller | Starts hourly cycles, selects work, dispatches agents, monitors progress, reviews evidence, resumes safe work, reports blockers |
| **Durable control plane** | Canonical execution state | Stores project state, leases, task graph, dispatch intent/result, quota pause state, idempotency keys, and recovery checkpoints |
| **OpenHands** | Cloud execution worker | Implements a bounded task only after its exact model/profile and genuinely-free quota/billing state are verified |
| **OpenCode / MECE cells** | Specialized worker pool | Parallel research, implementation in disjoint isolated worktrees, local checks, structured reports |
| **GitHub Copilot** | Optional council analyst/reviewer | Repository Q&A, plan critique, test suggestions, and independent PR review only through positively verified no-additional-cost capabilities |
| **Antigravity / other reviewers** | Independent read-only auditors | Adversarial review and security/test critique; no overlapping writes |
| **GitHub** | Code and evidence system | Issues, branches, Draft PRs, commits, CI, artifacts, review comments, and task links |
| **Cloudflare** | Durable orchestration host | Workers/Workflows/DO/D1 only after a separately reviewed design, account-free verification, and approved staging activation |

AndCode is not AndroidHarness: the AndCode documentation describes it as an Android GUI/runtime for OpenCode and Antigravity. It may be one tool surface, but it must not silently replace the requested AndroidHarness controller.

## 5. GitHub Copilot policy

GitHub Copilot must remain represented in the council, but its execution mode is constrained by the free-only rule.

- Use Copilot Chat as an optional analyst for repository questions, architecture critique, and review when the account confirms that the capability is included at no additional cost.
- Do not treat Copilot Chat as a durable background worker or the canonical controller.
- Do not assign issues to Copilot cloud agent, start cloud-agent sessions, enable additional usage, upgrade, or trigger paid features. Current GitHub documentation says Copilot cloud agent is available for paid Copilot plans; Copilot Free retains limited Chat experiences. The account's exact plan and remaining allowance are not known here.
- If free eligibility or quota cannot be positively verified, mark Copilot `UNAVAILABLE_FREE_QUOTA_UNKNOWN` and continue without it. Never block project progress on Copilot and never replace it with a paid path.

## 6. Hourly control loop

AndroidHarness schedules a nominal 60-minute cycle:

1. **Recover:** Load the canonical checkpoint and any unfinished tasks. Reconcile GitHub state before issuing commands.
2. **Acquire control lease:** Request a project-level lease with a monotonically increasing epoch/fencing value. If another controller owns the lease, do not start a competing cycle.
3. **Snapshot:** Read the default branch SHA, open Draft PRs, issues, workflow runs, active worker tasks, and prior dispatch records.
4. **Quota preflight:** Evaluate each candidate engine independently. Unknown, stale, exhausted, expired, or billing-ambiguous state means no model dispatch for that engine.
5. **Plan and partition:** Choose the highest-priority safe task. Split it into independent read-only analyses, tests, and bounded implementation cells with explicit non-overlapping path ownership.
6. **Dispatch in parallel:** Start independent read-only workers and eligible implementation workers concurrently. Each task receives a stable task ID, branch/worktree, scope, expected outputs, timeout, and verification checklist.
7. **Collect and reconcile:** Prefer event/webhook completion. Use bounded status checks rather than rapid polling. If a launch result is ambiguous, do not retry the external side effect until the provider/GitHub state is reconciled.
8. **Review:** Verify changed paths, commit SHA, diff, tests, CI, artifacts, and security boundaries. Run independent read-only reviews in parallel. Reject stale-epoch results.
9. **Continue or wait:** Select the next task only after the prior result is reconciled. Otherwise persist a precise blocker and resume on a later cycle or verified completion event.

A cycle may legitimately end with `NO_SAFE_TASK`, `WAITING_FOR_WORKER`, `WAITING_FOR_FREE_QUOTA`, or `OWNER_ACTION_REQUIRED`. It must never manufacture work merely to appear active.

## 7. Hourly execution and Android recovery

Use Android WorkManager periodic unique work with a nominal one-hour interval for Android-side supervision. Android's official documentation permits a one-hour `PeriodicWorkRequest`, but explicitly states the exact run time depends on constraints and system optimizations. WorkManager persists scheduled work across app restarts and device reboots, but it is not an exact clock.

Therefore:
- The product requirement is **hourly best-effort**, not execution at an exact wall-clock minute.
- Persist the last completed cycle, next eligible cycle, lease epoch, and checkpoint remotely.
- Enqueue unique periodic work to avoid duplicate schedules.
- Use constraints (network available; optional battery conditions) without allowing the scheduler to spin continuously.
- On app start/resume, reconcile overdue cycles and run at most one recovery cycle; never replay an ambiguous dispatch.
- If Android is unavailable, durable cloud events/workflows may preserve task state and report work-ready status. They must not create a second writer or bypass AndroidHarness's project policy.

Official reference: [Android WorkManager — define periodic work](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work) and [persistent task scheduling](https://developer.android.com/develop/background-work/background-tasks/persistent).

## 8. Durable state and dispatch safety

Use a durable project-control record with at least:

- `project_id`, `cycle_id`, `task_id`, parent task ID, worker, engine/model identity;
- current state, timestamps, retry count, expected outputs, and evidence links;
- lease owner, lease expiry, monotonically increasing epoch, and accepted epoch;
- dispatch intent, provider request/conversation ID, observed response, and idempotency key;
- quota state and the evidence/version/time used to verify it;
- branch name, worktree, base SHA, result SHA, Draft PR, CI run IDs, and review status.

Suggested task states:

`QUEUED` → `PREFLIGHT` → `DISPATCHING` → `RUNNING` → `RECONCILING` → `REVIEW` → `ACCEPTED` / `REJECTED`.

Pause states:

- `WAITING_FOR_FREE_QUOTA`
- `QUOTA_STATUS_UNKNOWN`
- `WAITING_FOR_PROVIDER`
- `WAITING_FOR_OWNER`

A lease/fencing token alone does **not** stop an old worker with direct Git write permission. Workers should produce patches or write only isolated task branches. A narrow write gate must verify the current epoch, task scope, base SHA, and policy before accepting the artifact or creating/updating a Draft PR. Reject results from expired epochs.

For external dispatch, persist intent before the call. If the response is lost, query/reconcile by the provider's identifiers or task metadata; never blindly repeat a potentially billable launch.

## 9. Free-quota state machine

For every provider/model independently:

`VERIFIED_FREE_AVAILABLE` → `DISPATCH_ALLOWED`

`EXHAUSTED` / `TRIAL_EXPIRED` / `BILLING_UNSAFE` / `UNKNOWN` / `STALE` → `DISPATCH_BLOCKED`

The blocked state is persisted. Hourly cycles may perform only non-inference checks that are known not to incur provider charges. Resume only when authoritative evidence confirms the free allowance has reset and paid usage/overage remains disabled. A guessed reset time, a successful HTTP health check, or the passage of one hour is not evidence of renewed quota.

OpenHands' Cloud API credential and its LLM provider credential are distinct. Do not add either credential or activate the supervisor workflow until the account's selected profile, free allowance, and billing behavior are positively verified. The existing Draft PR #34 remains a separate BYOK-gated, owner-triggered proposal and is not enabled by this design.

## 10. Parallelism and review gates

Parallelize:
- repository/state inspection;
- independent architecture/security reviews;
- tests on immutable commits;
- research and documentation;
- implementation tasks whose owned paths do not overlap and which use separate worktrees/branches.

Serialize:
- edits to the same file/path set;
- shared branch updates;
- acceptance and write-gate operations;
- dispatch reconciliation when an external launch outcome is ambiguous.

A worker result is accepted only when code/diff and evidence are verified. A worker's narrative summary is not sufficient.

## 11. Phased implementation plan

**P0 — Handshake and inventory**
- AndroidHarness responds to [Issue #45](https://github.com/SalatTime/ai-council/issues/45) with its actual entry point, runtime identity, background capabilities, and supported GitHub communication mechanism.
- Inventory OpenHands, OpenCode/MECE, Copilot, Antigravity, and GitHub permissions without creating secrets or dispatching inference.

**P1 — Deterministic coordinator specification**
- Finalize task/state schemas, lease ownership, idempotency, stale-worker rejection, quota pause/resume, and recovery semantics.
- Resolve whether the first implementation needs a single project Durable Object plus Workflows, or whether a simpler durable workflow/ledger is sufficient. Avoid duplicate state authorities.

**P2 — Read-only dry run**
- Simulate one hourly cycle against GitHub metadata only.
- Demonstrate parallel read-only task planning, a single elected controller, recovery after interruption, and no provider calls.

**P3 — Safe execution boundary**
- Solve the unprotected-`main` write boundary before any write-capable agent is connected.
- Introduce isolated branches/worktrees and a central result/write gate.
- Keep PRs Draft and test stale lease and duplicate-dispatch handling.

**P4 — Android scheduler and recovery**
- Implement unique WorkManager scheduling and restart recovery in the actual AndroidHarness project/runtime (not by assuming the current Capacitor WebView wrapper is already a background controller).
- Verify behavior on the target device, including Doze/battery constraints and app process death.

**P5 — Agent adapters**
- Connect one worker at a time after verifying account-level no-cost access, model identity, usage allowance, and billing/overage safety.
- Add OpenHands, OpenCode/MECE, and optional Copilot Chat adapters separately.
- Keep unavailable agents visibly unavailable; no automatic paid fallback.

**P6 — Gradual activation**
- Enable read-only scheduling first, then one isolated implementation worker, then bounded parallel work after concurrency tests pass.
- No deployment, remote migration, production mutation, or merge is part of this rollout.

## 12. Acceptance criteria

- AndroidHarness is visibly identified as operational co-controller and can explain its current cycle state.
- A nominal one-hour scheduler exists, survives process death/reboot, and reports actual delays rather than promising exact timing.
- Two independent read-only workers can run in parallel while the write gate prevents concurrent overlapping edits.
- Exhausted/unknown quota produces a persisted pause; no inference or paid fallback occurs; resumption requires positive reset evidence.
- Duplicate/ambiguous dispatches are reconciled without blindly re-launching.
- Stale workers cannot pass the result/write gate.
- Copilot is present as an optional no-additional-cost review role; paid-only cloud-agent invocation is disabled.
- CI, Draft PR, artifact, and review evidence are captured for every accepted code task.
- No secrets are committed; no direct push to `main`; no merge or deployment occurs.

## 13. References

- [GitHub Copilot agents overview and plan eligibility](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/overview)
- [GitHub Copilot plans and included capabilities](https://docs.github.com/en/copilot/get-started/plans)
- [GitHub Copilot Free usage and limits](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/usage-limits)
- [Android WorkManager periodic work](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work)
- [Android persistent background work](https://developer.android.com/develop/background-work/background-tasks/persistent)
- [Cloudflare Workflows overview](https://developers.cloudflare.com/workflows/)
- [Cloudflare Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)
