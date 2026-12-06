# AI Council — Shared Agent Constitution

This file is the shared project constitution for developer agents working in this repository, including OpenCode and Google Antigravity. It is not runtime application code and does not activate any provider.

## Non-negotiable rule: free only

- AI Council may call a provider only while its free allowance is positively verified as available.
- Never upgrade, buy credits, auto-recharge, add a payment method, or fall back to a paid model.
- If quota, reset timing, billing status, or eligibility is unknown or stale, fail closed and do not dispatch.
- Resume only after the free allowance is positively re-verified.
- Never treat another provider or model family as the identity of a stopped engine.
- Do not add fake providers, placeholder endpoints, or unverified models to the runtime provider registry.

## Secrets and sensitive files

- Never expose, print, read, copy, or commit secrets.
- Do not inspect `.env`, `.env.*` (except `.env.example` as noted below), `.dev.vars`, credential files, key files, token files, or auth folders.
- `.env.example` may be read only when necessary for configuration names. Never edit it.
- Do not add API keys, tokens, endpoints, or credentials to code, docs, configs, tests, logs, PR descriptions, or commits.
- If a secret appears in output or a file, stop, do not repeat it, and report the path to the owner.

## Change boundaries

- This scaffold is documentation/config only. Do not modify runtime application code, PR #28 changes, migrations, Wrangler files, GitHub Actions workflows, secrets, D1 or Durable Object state, the provider registry, or billing.
- No production or staging deploy.
- No remote D1 or Durable Object writes, migrations, or schema changes without separate explicit owner approval.
- No merge to `main`. All PRs must remain Draft unless the owner explicitly changes that.
- Do not push to `main`, force-push shared branches, rewrite history, or delete remote resources.
- Stop for security, billing, or any irreversible operation, and ask the owner.

## Current blockers to preserve

Do not claim these are solved. Do not write tests or docs that assume they are solved:

- global D1 holds/outbox.
- model-family-quota identity.
- authenticated Worker routing.

If a change touches these areas, state the blocker, the evidence, and what remains unverified.

## Truthful progress

- Do not claim a provider, integration, model, deployment, or test is connected or passing unless it was actually verified.
- Do not present local checks as CI. Report the exact command, environment, and result separately.
- If CI is not expected, say why. For example, a stacked PR whose base is a review branch may not run the default CI workflow.
- Every behavior change needs a test. Documentation-only changes do not need new tests, but must be checked for accuracy.
- Keep PRs Draft and describe what was not run.

## Agent workflow

- Use an isolated worktree and a dedicated branch for each agent.
- Declare file ownership before editing. Keep scopes disjoint.
- One agent must not edit files while another agent is reviewing the same files. Use a hard handoff or disjoint files.
- OpenCode is the implementation and test agent. Antigravity is the independent read-only reviewer.
- The reviewer reports severity-ranked findings with file and line evidence, reproduction, and a false-positive check. The reviewer does not edit.
- The implementer proposes a plan first, edits only owned files, runs only authorized checks, and leaves the PR Draft.
- Record handoffs and results in the PR or the WAVE report. Do not claim a review or test run that did not happen.

## Authorized local checks

Run only checks that are available and relevant, and report exact output:

- `npm test`
- `npm run check`
- `npm run registry:check`
- `node --test`
- `python3 tests/test_quota_migration.py`
- `python3 tests/test_quota_concurrency.py`

Do not install dependencies, connect a provider, or run remote commands just to make a check pass.

## Developer tools are not runtime providers

OpenCode and Antigravity are developer tools. Their models must never be added to the AI Council runtime provider registry, gateway, quota ledger, or dispatch path. This repository's free-only runtime rules apply to AI Council providers, not to the developer's chosen coding assistant. Still, do not enable paid developer-tool features or API keys in this repository. Do not make a local OpenCode or Antigravity installation a prerequisite for repository-side documentation, config, or review work.
