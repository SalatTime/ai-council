# Cell: OpenCode Implementer

Template only. Replace every `{{PLACEHOLDER}}` before use. Do not claim this cell ran.

## Cell identity

- Cell ID: `{{CELL_ID}}`
- Tool: OpenCode
- Agent: `council-implementer`
- Branch: `{{BRANCH}}`
- Worktree: `{{WORKTREE}}`
- Base branch: `{{BASE_BRANCH}}`
- PR: `{{PR_NUMBER}}` (Draft)
- Checkpoint commit: `{{CHECKPOINT_COMMIT}}`

## Scope

- Owned files: `{{FILE_SCOPE}}`
- Forbidden: every file outside `{{FILE_SCOPE}}`, plus every protected path in `AGENTS.md` and `opencode.jsonc`.
- Authorized checks: `{{CHECK_COMMANDS}}`
- Out of scope: `{{OUT_OF_SCOPE}}`

## Plan first

Before editing, write:

1. The smallest change that satisfies the cell.
2. The files you will edit and why each is in scope.
3. The checks you will run and the expected result.
4. The risks and blockers you already know.
5. What you will not touch.

Wait for the owner or coordinator to confirm the scope if it is ambiguous.

## Implementation rules

- Read `AGENTS.md` first.
- Do not read or print secrets, `.env*`, `.dev.vars`, credentials, keys, tokens, or auth folders.
- Do not add providers, API keys, endpoints, or OpenCode models to the runtime registry.
- Do not edit another agent's files while that agent is reviewing them.
- Do not push, merge, deploy, migrate remote data, or mark the PR ready.
- Stop for security, billing, or irreversible operations.

## Report

- Files changed and one-line reasons.
- Exact commands run, environment, and results.
- Tests added or updated.
- What was not run and why.
- Handoff note for `council-auditor`.
