# AI Council Gemini Autopilot

Adds a guarded, approximately 20-minute Gemini engineering workflow.

## Security design

- Gemini is called through the Gemini Developer API directly; no agentic CLI or shell tools are given to the model.
- The API key exists only in the single bounded request step. It is not included in the prompt, repository artifacts, or later jobs.
- Gemini receives limited repository context and returns a single-file unified patch.
- The patch is restricted to existing Markdown files under `docs/` and HTML/CSS files under `web/`. JavaScript and tests are never modified by the model.
- A separate unprivileged job validates the patch and runs tests without the Gemini key or write token.
- A final publisher job receives only the validated patch. It does not run repository scripts and has no Gemini key.
- GitHub write permissions are limited to the publisher job; the Gemini planning job is read-only.
- Runs are serialized, time-limited, and create Draft PRs only. No automatic merge or deployment.

## Required owner setup before activation

1. Repository Actions secret `GEMINI_API_KEY` is configured.
2. Repository Actions variable `AI_COUNCIL_AUTOPILOT_ENABLED=true` is set only after confirming the Google project remains on Free tier and has no paid billing.
3. Do not add a payment method, enable Cloud Billing, or permit paid fallback.

## Limitations

- GitHub scheduled workflows are best-effort; the 20-minute cadence is approximate and may be delayed or dropped.
- Gemini Free quotas are model/project-specific and can be exhausted. HTTP errors cause the run to stop; there is no retry, model fallback, or paid fallback.
- The workflow has not yet been activated or tested with the owner's secret.
- The first real run must be monitored before relying on the schedule.

## Safety

No secret values are stored in the repository. No provider has been activated in the AI Council runtime. No Cloudflare/D1 writes, migrations, production changes, merges, or deployments are performed.