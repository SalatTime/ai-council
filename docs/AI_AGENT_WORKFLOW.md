# AI Agent Workflow: OpenCode + Google Antigravity

Status: repository-side scaffold only. This PR does not install, connect, authenticate, or verify either tool. No provider, API key, endpoint, model, or billing change was added to the AI Council runtime.

## Scope

This is a developer-tool team scaffold:

- **OpenCode** is the implementation and test agent.
- **Google Antigravity** is the independent read-only reviewer.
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

Install the desktop app for macOS, Windows, or Linux from the official download page. The official download page lists desktop builds. This scaffold assumes a local desktop workspace.

### OpenCode

- Downloads for desktop and CLI: <https://opencode.ai/download/>
- Documentation: <https://opencode.ai/docs/>
- Configuration: <https://opencode.ai/docs/config/>
- Permissions: <https://opencode.ai/docs/permissions/>
- Agents: <https://opencode.ai/docs/agents/>
- Models and local models: <https://opencode.ai/docs/models/>

OpenCode is open source. Install it from the official links above.

## Desktop requirement

Both tools need a desktop environment for full project work. They need a real workspace, local files, Git, and a terminal or desktop app.

Preparing, reviewing, and merging this scaffold does not require a local installation. This PR was prepared and validated in the OpenHands cloud workspace. The desktop requirement applies only when the owner later wants to run OpenCode or Antigravity interactively. Do not block repository-side documentation, config, or review work on a local install.

ChatGPT on Android cannot itself install or run Antigravity or OpenCode. It is a chat client, not a desktop package manager or agent runtime. Do not claim that either tool has an Android companion for this setup. Install and run them on a desktop operating system when interactive use is needed.

## Free-tier boundaries

### Antigravity

The official pricing page lists an Individual plan at $0/month with a baseline agent quota refreshed weekly and Gemini 4 Hydrogen included. Paid Pro and Ultra plans add higher quotas, more models, Remote Control, and optional AI credit overages.

For this scaffold:

- Use the Individual free plan only.
- Do not buy credits.
- Do not enable overages.
- Do not add a payment method or upgrade.
- Use a local desktop workspace.
- Remote-project, remote-browser, and other paid or plan-specific capabilities differ by plan. Do not enable or rely on them here.
- If quota or plan status is unclear, stop and ask the owner.

### OpenCode

OpenCode has a free-model list, but it may be temporary, capacity-limited, or changed. Provider and model availability varies. Data retention and privacy terms also vary by provider and model.

Never assume that "free" means private, unlimited, or suitable for sensitive data. Check the current provider and model terms before use. Do not configure OpenCode Go, paid providers, or API keys in this repository.

For a no-remote-inference route, a local model through Ollama is an optional developer-tool choice. This scaffold does not install or configure Ollama. See the OpenCode local-model documentation at <https://opencode.ai/docs/models/> and the official Ollama site at <https://ollama.com/>.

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

The existing `GEMINI.md` is separate project documentation and is not modified by this scaffold.

Antigravity frontmatter note: the current Antigravity App custom-subagent documentation lists `read_file` as the read tool and does not document a separate search tool for this frontmatter. The same page is inconsistent about the command-policy key (`command` in the property table, `commandExecutionPolicy` in the example), so this scaffold omits that key and simply does not grant `run_command`. Do not invent a tool name or a frontmatter key to fill the gap.

## Manual setup checklist

This checklist was not performed by this PR.

1. Install the Antigravity desktop app from the official download link.
2. Install OpenCode from the official download or CLI link.
3. Sign in to Antigravity with a personal account and confirm the Individual free plan. Do not add payment or credits.
4. Open this repository in Antigravity. Confirm it discovers `AGENTS.md` and `.agents/agents/council-auditor.md`.
5. Invoke `council-auditor` as a subagent for review. Do not select it as the main agent.
6. Open this repository in OpenCode. Confirm it reads `opencode.jsonc` and discovers `.opencode/agents/council-implementer.md`.
7. Select a free or local model in OpenCode. Do not add API keys or configure OpenCode Go.
8. Use the WAVE templates to declare disjoint file scopes before any edit.
9. Keep every PR Draft. Do not merge, deploy, or push to `main`.

## Safety rules

- Free only. No paid fallback, no auto-recharge, no credit purchase, no payment method.
- Fail closed when quota or billing status is unknown or stale.
- Never expose, print, read, copy, or commit secrets.
- Do not inspect `.env`, `.env.*`, `.dev.vars`, credentials, keys, tokens, or auth folders.
- `.env.example` may be read only if necessary. Never edit it.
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

## Validation performed by this PR

This PR ran repository-local checks only. It did not install dependencies, connect a provider, or touch a remote D1, Durable Object, Worker, or deployment.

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

No CI run is expected from a stacked Draft PR whose base is `review/pr27-alarm-retry-bound`. Do not describe the local checks above as CI.

## What this scaffold does not do

- It does not install or connect OpenCode or Antigravity.
- It does not authenticate either tool.
- It does not add API keys, endpoints, providers, or models.
- It does not enable OpenCode Go, Antigravity credits, or any paid feature.
- It does not modify runtime application code, PR #28 changes, migrations, Wrangler files, GitHub Actions workflows, secrets, D1/Durable Object state, the provider registry, or billing.
- It does not claim that a review, wave, or test ran.
