# AI Agent Workflow: OpenCode + Google Antigravity (Desktop and Android)

Status: repository-side scaffold and documentation update only. This document does not install, connect, authenticate, or verify either tool on any device. The Android path below is documented from official app and provider sources; it was not executed as part of this documentation change. No provider, API key, endpoint, model, quota, or billing change was added to the AI Council runtime.

## Scope

This is a developer-tool team scaffold:

- **OpenHands cloud workspace** is the coordinator and worker for repository-side preparation, diff review, and authorized checks. It is not a model provider.
- **OpenCode** is the implementation and test agent.
- **Google Antigravity** is the independent read-only reviewer.
- **AndCode** on Android is only the local GUI and runtime wrapper for OpenCode and Antigravity. It is not a third role and does not provide model access, quotas, or credentials.
- **`AGENTS.md`** is the shared project constitution consumed by both tools.
- **`.mece/WAVE.md`** and `.mece/cells/` are reusable coordination templates. They are not a claim that a wave ran.

This is not production AI Council inference. OpenCode and Antigravity models must never be added to the AI Council runtime provider registry, gateway, quota ledger, or dispatch path.

## Official installation links

### Google Antigravity

- Desktop download: <https://antigravity.google/download/>
- Documentation overview: <https://antigravity.google/docs/overview/>
- Custom subagents: <https://antigravity.google/docs/subagents/>
- Permissions: <https://antigravity.google/docs/permissions/>
- Plans and pricing: <https://antigravity.google/pricing/>

Desktop builds for macOS, Windows, and Linux are available from the official download page. A desktop workspace remains the recommended option for long implementation sessions, large repositories, and full local tooling.

### OpenCode

- Downloads for desktop and CLI: <https://opencode.ai/download/>
- Documentation: <https://opencode.ai/docs/>
- Configuration: <https://opencode.ai/docs/config/>
- Permissions: <https://opencode.ai/docs/permissions/>
- Agents: <https://opencode.ai/docs/agents/>
- Models and local models: <https://opencode.ai/docs/models/>

OpenCode is open source. Install it from the official links above.

### Android: AndCode

- F-Droid package page: <https://f-droid.org/packages/com.yugahashimoto.andcode/>
- Upstream GitHub releases: <https://github.com/yuga-hashimoto/and-code/releases>
- Upstream repository: <https://github.com/yuga-hashimoto/and-code>

AndCode is an MIT-licensed, independent Android app. Its package is `com.yugahashimoto.andcode`. It runs the official OpenCode CLI (stable) and Google Antigravity CLI (beta) on-device through PRoot, with no PC required. It is not affiliated with OpenCode, Google, or the AI Council project.

Verified on 2026-12-06:

- The F-Droid package page listed build 1.2.30 (version code 69) and also showed a newer 1.2.31 build as suggested. Both list `arm64-v8a` and `x86_64` and require Android 8.0 or newer.
- The upstream GitHub latest release was `v1.2.41`.
- AndCode does not provide model access, subscriptions, or quotas. Authentication, model access, inference, and provider communication go directly from the on-device CLI to the provider the user configured.
- The app requests broad storage access. The F-Droid permission list includes `MANAGE_EXTERNAL_STORAGE`. Grant only the access the task needs; do not give full storage unless it is genuinely required.
- The UI supports Arabic and provides tool-approval prompts. These are convenience and review controls, not a security boundary.
- PRoot is a compatibility runtime, not a full security sandbox. Do not select Full Access or bypass-permissions modes.

Install from F-Droid or a signed upstream GitHub release. Prefer F-Droid for update notifications. Do not install unsigned or mirrored APKs.

## Platform options: desktop and Android

Desktop remains available and is recommended for long implementation sessions, large repositories, and full local tooling. It is no longer the only option.

Android is now a documented option through AndCode. It runs OpenCode and Antigravity on-device through PRoot and does not require a PC. The observed Android environment for this note is Android 14 on ARM64. No device identifiers are recorded here.

Preparing, reviewing, and merging this documentation does not require a local installation. This update was prepared and checked in the OpenHands cloud workspace. Do not block repository-side documentation, config, or review work on a local install.

### Role mapping

| Role | Desktop | Android |
|---|---|---|
| Coordinator and worker | OpenHands cloud workspace | OpenHands cloud workspace, not AndCode |
| Implementer | OpenCode desktop or CLI | OpenCode inside AndCode (stable) |
| Read-only auditor | Antigravity desktop app | Antigravity inside AndCode (beta) |

AndCode is only the local GUI and runtime for the two developer tools. It is not a coordinator, not a provider, and not a source of model access or quota.

### Android resource caveats

PRoot and the Debian rootfs consume storage and RAM. AndCode may be resource-heavy. Start with OpenCode only, run one runtime or agent session at a time, and close other apps. Install the Antigravity Debian rootfs only if storage is sufficient and after the safety checks. No local model inference is required: the agent CLI runs locally, but inference is remote.

### OpenHands Mobile

OpenHands Mobile (<https://github.com/OpenHands/openhands-mobile>) is not a direct solution for OpenHands Cloud. Its upstream README describes an early MVP that connects to a reachable agent-server using a host URL and session API key, and states that OpenHands Cloud login is not supported yet. Keep the existing OpenHands Cloud connector as the actual cloud worker. Do not substitute OpenHands Mobile for it.

### Third-party mobile IDE caution

Google Play also lists "Mobile IDE for Antigravity AI" (<https://play.google.com/store/apps/details?id=dev.luch.antigravity>), an independent third-party client. Its listing states that it is not an official Google product and that its Pro subscription renews automatically. Do not use it in this workflow: it conflicts with the free-only and no-auto-renew rules.

ChatGPT on Android is a chat client. It cannot install or run OpenCode or Antigravity. AndCode is the documented Android runtime for this workflow.

## Free-tier boundaries

### Antigravity

The official pricing page lists an Individual plan at $0/month with a baseline agent quota refreshed weekly and Gemini 4 Hydrogen included. Paid Pro and Ultra plans add higher quotas, more models, Remote Control, and optional AI credit overages.

Official settings documentation states that the AI credits fallback `Use AI Credits (useG1Credits)` is off by default, and that `Enable Telemetry` is located in the Settings panel under the Account section. The official Terms of Service state that interactions are recorded and stored and may be accessed by Google employees and contractors. Turning telemetry off is not zero data processing: the Terms also state that Google still uses data to provide the service, process feedback, and help keep Antigravity safe. Do not send confidential or private material. This repository is public, but source-policy and data implications still apply.

For this scaffold:

- Use the Individual free plan only.
- Verify the free plan and remaining quota before starting Antigravity. If plan, quota, eligibility, reset, or billing status is unclear or stale, stop and ask the owner.
- Do not buy credits, enable overages, add a payment method, or upgrade to Pro or Ultra.
- Keep `Use AI Credits (useG1Credits)` OFF.
- Keep `Enable Telemetry` OFF under global Account settings.
- Do not enable remote-project, remote-browser, or other paid or plan-specific capabilities.
- On Android, Antigravity is beta inside AndCode and needs a Debian Bookworm rootfs. Install it only after the safety checks and only if storage is sufficient.
- Keep the Antigravity reviewer `read_file`-only. It must not edit files or execute shell commands.
- Do not use a third-party mobile IDE that requires an auto-renewing subscription.

### OpenCode

OpenCode official documentation lists several free models only for a limited time. DeepSeek V4.1 Flash Free and Hy4 flash Free explicitly state a zero-retention policy and no use of data for model training. Other free models may retain data or use it to improve the model. Do not claim a quota is known when it is not published.

Never assume that "free" means private, unlimited, or suitable for sensitive data. Check the current provider and model terms before use. Fail closed if free quota, eligibility, reset, billing, or model data terms are unclear. Do not configure OpenCode Go, Console billing, auto-recharge, paid providers, or API keys in this repository.

On Android, OpenCode runs as the stable runtime inside AndCode. No local model inference is required: the agent CLI runs locally and inference is remote. A local model through Ollama remains an optional, resource-heavy developer-tool choice. This scaffold does not install or configure Ollama. See the OpenCode local-model documentation at <https://opencode.ai/docs/models/> and the official Ollama site at <https://ollama.com/>.

## Repository files

| File | Purpose |
|---|---|
| `AGENTS.md` | Shared constitution: free-only rules, secret rules, change boundaries, blockers, truthful progress, agent workflow. |
| `opencode.jsonc` | OpenCode V2 project config: shell asks by default, narrow read-only Git and local-check allowlist, explicit denies, protected paths. |
| `.opencode/agents/council-reviewer.md` | OpenCode read-only reviewer subagent. Denies edit, shell, subagents, web, and external directories. |
| `.opencode/agents/council-implementer.md` | OpenCode implementation and test agent. Proposes a plan first, owns non-overlapping files, runs authorized checks, leaves the PR Draft. |
| `.agents/agents/council-auditor.md` | Native Antigravity custom agent. Read-only review with `read_file`; `subagent: true`, `mainAgent: false`, no terminal. |
| `.mece/WAVE.md` | Coordination template for disjoint implement/review scopes and reporting. |
| `.mece/cells/` | Reusable implementer, reviewer, and report templates. |

The existing `GEMINI.md` is separate project documentation and is not modified by this scaffold or this documentation update.

Antigravity frontmatter note: the current Antigravity App custom-subagent documentation lists `read_file` as a tool and does not document a separate search tool for this frontmatter. The command-policy key is `commandExecutionPolicy`. This scaffold does not grant `run_command`, so it does not use that key. Do not invent a tool name or frontmatter key to fill the gap.

## Manual setup checklist

These checklists were not performed by this documentation change.

### Desktop

1. Install the Antigravity desktop app from the official download link.
2. Install OpenCode from the official download or CLI link.
3. Sign in to Antigravity with a personal account and confirm the Individual free plan. Keep `Use AI Credits` OFF and `Enable Telemetry` OFF. Do not add payment or credits.
4. Open this repository in Antigravity. Confirm it discovers `AGENTS.md` and `.agents/agents/council-auditor.md`.
5. Invoke `council-auditor` as a subagent for review. Do not select it as the main agent.
6. Open this repository in OpenCode. Confirm it reads `opencode.jsonc` and discovers `.opencode/agents/council-implementer.md`.
7. Select a free or local model in OpenCode. Do not add API keys, configure OpenCode Go, connect Console billing, or enable auto-recharge.
8. Use the WAVE templates to declare disjoint file scopes before any edit.
9. Keep every PR Draft. Do not merge, deploy, or push to `main`.

### Android via AndCode

1. Install AndCode from F-Droid (<https://f-droid.org/packages/com.yugahashimoto.andcode/>) or from a signed upstream GitHub release (<https://github.com/yuga-hashimoto/and-code/releases>). Do not install an unsigned or mirrored APK.
2. Open AndCode, choose **This Android device**, then **Set up**.
3. Clone only this public repository. Do not add credentials, tokens, or private repositories.
4. Run OpenCode first. Leave Antigravity uninstalled until the OpenCode path is verified.
5. Confirm `AGENTS.md` and `opencode.jsonc` are loaded. Confirm the shell permission stays at **ask**.
6. Inspect every command before approval. Do not select Full Access or bypass-permissions modes.
7. Never run `git push`, `git merge`, a deploy, a Wrangler command, or a D1/Durable Object command from Android.
8. Before starting Antigravity, turn **Enable Telemetry** OFF and ensure **Use AI Credits (useG1Credits)** is OFF. Verify the free plan and remaining quota first. If any of these is unclear, stop.
9. Invoke `council-auditor` as the Antigravity reviewer. It stays `read_file`-only and must not edit files or execute shell commands.
10. Run one runtime at a time. Close other apps, and install the Antigravity Debian rootfs only if storage is sufficient and the safety checks above are complete.

## Safety rules

- Free only. No paid fallback, no auto-recharge, no credit purchase, no payment method.
- Fail closed when quota or billing status is unknown or stale.
- Never expose, print, read, copy, or commit secrets.
- Do not inspect `.env`, `.env.*`, `.dev.vars`, credentials, keys, tokens, or auth folders.
- `.env.example` may be read only if necessary. Never edit it.
- Do not add API keys, tokens, endpoints, quotas, provider/model enablement, billing configuration, app integration code, or runtime modifications to this repository.
- On Android, grant only the storage access the task needs. Do not give full storage unless it is genuinely required.
- Do not use Full Access or bypass-permissions modes. PRoot is a compatibility runtime, not a security boundary.
- Do not send confidential or private material to Antigravity. Telemetry off is not zero data processing.
- On Android, start with OpenCode only. Run one runtime at a time, close other apps, and install the Antigravity Debian rootfs only if storage is sufficient.
- No local model inference is required. The agent CLI runs locally, but inference is remote.
- Do not use a third-party mobile IDE that requires an auto-renewing subscription.
- Do not add OpenCode or Antigravity models to the AI Council runtime provider registry, gateway, quota ledger, or dispatch path.
- No production or staging deploy.
- No remote D1 or Durable Object writes, migrations, or schema changes without separate explicit owner approval.
- No merge to `main`. All PRs remain Draft.
- Preserve the current blockers: global D1 holds/outbox, model-family-quota identity, and authenticated Worker routing.
- No fake providers or false progress. Do not claim a tool, provider, deployment, or test is connected or passing unless verified.
- Tests are required for behavior changes. Distinguish local checks from CI.
- Use isolated worktrees and branches with non-overlapping file ownership.
- One agent must not edit files while another agent is reviewing the same files.
- Stop for security, billing, or irreversible operations.

## Authorized local checks

Run only when relevant, and report the exact command and result:

```sh
npm test
npm run check
npm run registry:check
node --test
python3 tests/test_quota_migration.py
python3 tests/test_quota_concurrency.py
```

Do not install dependencies or connect a provider just to make a check pass.

## Validation performed

### Scaffold PR #29

This scaffold ran repository-local checks only. It did not install dependencies, connect a provider, or touch a remote D1, Durable Object, Worker, or deployment.

| Check | Result |
|---|---|
| `python3 -m json.tool opencode.jsonc` | Pass |
| Schema-shape check of `opencode.jsonc` against `https://opencode.ai/config.json` (top-level keys, 145 permission rules, `action`/`resource`/`effect`, effect enum) | Pass |
| Structural frontmatter check for the three agent Markdown files | Pass |
| `npm run check` | Exit 0 |
| `npm run registry:check` | Exit 0; `Registry valid. Active providers: 0 \| Discovery queue: 4 \| Default: BILLING_RISK` |
| `npm test` | 305 pass, 0 fail |
| `python3 tests/test_quota_migration.py` | 47 tests, OK |
| `python3 tests/test_quota_concurrency.py` | 1 test, OK |
| Trailing-whitespace scan of the new files | None found |
| `git status --porcelain` | Only the new scaffold paths |
| Official documentation links | HTTP 200 on 2026-12-06 |

A full YAML parser was not available in the environment. The frontmatter was checked with a structural parser for the simple YAML subset used here, and the field and tool names were checked against the current official OpenCode and Antigravity documentation.

No CI run was expected from the stacked Draft scaffold PR whose base was `review/pr27-alarm-retry-bound`. Those were local checks, not CI.

### Android documentation follow-up

This follow-up is docs-only. It did not install AndCode, run either tool on Android, connect a provider, or touch any remote service.

| Check | Exact command | Result |
|---|---|---|
| Whitespace | `git diff --check` | Exit 0 |
| Scope | `git diff --stat` | Only `docs/AI_AGENT_WORKFLOW.md` |
| Stale-claim scan | `sed -n '1,/^## Validation performed$/p' docs/AI_AGENT_WORKFLOW.md \| grep -nE "no Android option\|Both tools need a desktop\|Do not claim that either tool has an Android companion\|desktop requirement"` | No matches (exit 1) |
| Link check | `grep -oE 'https://[^ >)]*' docs/AI_AGENT_WORKFLOW.md \| sed 's/[`.,]$//' \| grep -v '\[\^' \| sort -u \| while read -r u; do curl -sL -o /dev/null -w "%{http_code} $u\n" --max-time 25 "$u"; done` | All 18 URLs HTTP 200 on 2026-12-06 |
| Diff review | `git diff -- docs/AI_AGENT_WORKFLOW.md` | Reviewed; docs-only |
| Working tree | `git status --porcelain` | Only `M docs/AI_AGENT_WORKFLOW.md` |

No CI run is claimed for this stacked Draft PR targeting `docs/agent-team-scaffold`. Only the local documentation checks above were run.

## What this document does not do

- It does not install or connect OpenCode or Antigravity on desktop.
- It does not install AndCode or run either tool on Android.
- It does not verify on-device behavior, provider authentication, free-plan eligibility, or quota.
- It does not authenticate either tool.
- It does not add API keys, endpoints, providers, models, quotas, billing configuration, app integration code, or runtime modifications.
- It does not enable OpenCode Go, Console billing, auto-recharge, Antigravity credits, telemetry, or any paid feature.
- It does not treat PRoot or the AndCode app as a security sandbox.
- It does not modify runtime application code, PR #28 changes, migrations, Wrangler files, GitHub Actions workflows, secrets, D1/Durable Object state, the provider registry, or billing.
- It does not claim that a review, wave, Android run, or test ran.
