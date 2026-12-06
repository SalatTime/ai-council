# Cell: Antigravity Independent Reviewer

Template only. Replace every `{{PLACEHOLDER}}` before use. Do not claim this cell ran.

## Cell identity

- Cell ID: `{{CELL_ID}}`
- Tool: Google Antigravity
- Agent: `council-auditor`
- Review target: `{{REVIEW_SCOPE}}`
- Files under review: `{{FILE_SCOPE}}`
- Base: `{{BASE_BRANCH}}`
- Head: `{{HEAD_BRANCH}}` at `{{HEAD_COMMIT}}`
- PR: `{{PR_NUMBER}}` (Draft)
- Checkpoint required before review: `{{CHECKPOINT_COMMIT}}`

## Read-only contract

- Use only `read_file`, the documented read tool for Antigravity App custom agents. The parent must provide the exact file list; do not invent a search tool name.
- Do not edit, create, delete, or run terminal commands.
- Do not review while the implementer is editing the same files. Start only after the checkpoint is posted and the implementer has stopped writing.
- Do not request secrets, `.env*`, `.dev.vars`, credentials, keys, tokens, or auth folders. If a secret is visible, stop and report only the path.

## Review checklist

- Correctness and regressions in the changed files.
- Secret exposure and unsafe file access.
- Paid fallback, auto-recharge, or fail-open billing or quota behavior.
- Fake provider identity or false progress claims.
- Preservation of the current blockers: global D1 holds/outbox, model-family-quota identity, authenticated Worker routing.
- Tests: are they real, relevant, and accurately described as local or CI?
- Documentation/config claims: do they imply a tool, provider, deployment, or test is connected when it is not?

## Report

1. Verdict: approve, approve with findings, or block.
2. Findings in severity order: critical, high, medium, low, note.
3. For each finding: file and line, evidence, impact, reproduction or reasoning path.
4. False-positive check performed.
5. What was not verified.
