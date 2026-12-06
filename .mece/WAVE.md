# WAVE Coordination Template

Status: reusable template only. This file does not start a wave, connect an agent, or claim that a review or test ran. Replace the placeholders in `.mece/cells/` for a real task.

## Purpose

Coordinate one implementation/test agent (OpenCode) and one independent read-only reviewer (Google Antigravity) on a bounded change without overlapping writes.

## Cells

| Cell | Tool | Role | May write | May run | Report |
|---|---|---|---|---|---|
| Implementer | OpenCode | Plan, implement, test | Only the files in the cell's `file_scope` | Only the authorized checks in `AGENTS.md` | Implementer report |
| Reviewer | Antigravity | Independent review | Nothing | No shell | Reviewer report |
| Owner | Human | Decide, approve, merge | Any, after review | Any, after approval | Decision |

## Disjoint scope rule

- The implementer declares its `file_scope` before editing.
- The reviewer receives a `review_scope` that is read-only.
- One agent must not edit while the other reviews the same files.
- If the scopes overlap, stop. Either split the files into disjoint cells or use a hard handoff: the implementer stops writing, posts a checkpoint, and the reviewer starts.
- The reviewer must not ask the implementer to edit files during the review. It reports findings; the owner decides the next cell.

## Handoff protocol

1. Owner creates a cell from the templates and fills in the scope.
2. Implementer proposes a plan and confirms the owned files.
3. Implementer edits only owned files and runs only authorized checks.
4. Implementer posts a checkpoint: commit, changed files, exact checks, and unverified items.
5. Reviewer reviews only after the checkpoint. It uses `read_file` only and reads only files named in the review scope.
6. Reviewer posts severity-ranked findings with evidence, reproduction, and a false-positive check.
7. Implementer addresses accepted findings in a new cell, or the owner closes them with a reason.
8. The PR remains Draft until the owner explicitly decides otherwise.

## Reporting contract

Every cell reports:

- Scope and files.
- What changed and why.
- Exact commands run, environment, and results.
- What was not run.
- Risks, blockers, and open questions.
- Whether a secret, billing, deployment, or irreversible operation was encountered.

Do not claim a review, test, CI run, provider connection, or deployment that did not happen.

## Stop conditions

Stop and ask the owner for any of these:

- A secret is exposed or a sensitive file must be read.
- A paid provider, credit purchase, auto-recharge, or billing change is proposed.
- A production or staging deploy, remote D1 or Durable Object write, migration, or schema change is proposed.
- A merge to `main`, a push to a shared branch, history rewrite, or destructive command is proposed.
- The work would overlap another agent's active write scope.
- The evidence does not support the claimed result.

## Templates

- `.mece/cells/opencode-implementer.md`
- `.mece/cells/antigravity-reviewer.md`
- `.mece/cells/wave-report.md`
