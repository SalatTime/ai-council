# Free-only provider onboarding — Phase 1 audit and scaffold

**Date:** 2026-12-05
**Branch:** `setup/free-only-provider-onboarding-phase1`
**Status:** Draft review only. No provider is activated, no Worker is deployed, no D1 write or migration was executed, and no production resource was touched.

## Executive summary

- The five-minute scheduled reconciliation is safe in the fail-closed sense: it only changes rows that are still `reserved`, it is bounded to five rows per phase, and it never releases a reservation that has a dispatch marker.
- The main gap was operational: if the D1 tables or migration columns are absent, the old handler threw a raw database error from `ctx.waitUntil`. The handler now performs a read-only schema preflight and returns a sanitized status (`schema_not_ready` or `reconciliation_failed`) without running the update phases.
- All four candidate providers remain quarantined in `registry/providers.json` with `status: BILLING_RISK` and `officialEvidence: []`. This phase adds public-document evidence notes only; it does not claim that any provider is free for this account.
- Safe adapter scaffolding was added in `src/provider-adapters.js`. It contains no network code, and `worker/index.js` still injects disabled adapters only.
- The existing `*/5 * * * *` cron is preserved. It is database maintenance, not AI inference, and Cloudflare Cron cannot run OpenHands coding tasks.

## 1. Scheduled reconciliation audit

### 1.1 What runs

`worker/index.js` exports `handleScheduledReconciliation(controller, env)`. The default `scheduled()` handler passes it to `ctx.waitUntil`.

It calls `D1QuotaLedger.reconcileStaleReservations({ now, batchSize: 5 })`, which runs two conditional updates:

1. **Before dispatch:** release `reserved` rows that have no `dispatch_started_at_ms` and whose `created_at_ms` is at least two minutes old. Terminal reason: `reservation_expired_before_dispatch`.
2. **After dispatch:** mark `reserved` rows that have a `dispatch_started_at_ms` at least thirty minutes old as `unknown`. Terminal reason: `dispatch_timeout_unknown`. The existing trigger holds the provider.

Both updates are limited by `LIMIT 5` and are conditional on `status = 'reserved'`.

### 1.2 Safety properties confirmed

- **Idempotent:** every update requires `status = 'reserved'`. A terminal row is never changed again. A second run over the same data changes zero rows.
- **Bounded:** at most five rows per phase per run. The 0008 index `idx_quota_reservations_reconciliation` supports the scan.
- **No early release of a fresh reservation:** the pre-dispatch threshold is two minutes, which is much longer than the gateway's reserve → `markDispatchStarted` window. A reservation created by the current request is not old enough to be released.
- **Dispatched reservations are never refunded:** the pre-dispatch update requires `dispatch_started_at_ms IS NULL`. A dispatched row can only move to `unknown`, which preserves the reservation and holds the provider through `quota_reservations_after_unknown`.
- **Repeated or overlapping cron runs are safe:** D1 serializes writes. Whichever run changes the row first makes it terminal; the other run sees zero matching rows.
- **Errors remain fail-closed:** if reconciliation fails, reservations stay `reserved`. The gateway already blocks a provider with a pending reservation, so no dispatch can start while reconciliation is unhealthy.
- **No model inference:** the scheduled handler only runs a read-only schema probe and updates reservation lifecycle rows. It never calls an adapter, a provider, or a model.

### 1.3 Missing tables and unapplied migrations

The staging database currently has zero tables, and the production database must not be touched.

Before this change, the first update threw `no such table` (or `no such column` for a partially applied migration) out of `handleScheduledReconciliation`, and `ctx.waitUntil` received a rejected promise. That was not data-destructive, but it was noisy and unstructured.

The handler now:

1. Runs a read-only probe (`SELECT reservation_id, status, created_at_ms, dispatch_started_at_ms FROM quota_reservations LIMIT 1`) that validates the exact table and columns reconciliation needs. This avoids relying on `sqlite_master` introspection, which some D1 Worker bindings restrict.
2. If the probe fails because the table or a column is absent, returns `reconciliationStatus: "schema_not_ready"` and runs no update.
3. If an update fails with `no such table` or `no such column`, returns `schema_not_ready` and no error detail.
4. If any other error occurs, returns `reconciliationStatus: "reconciliation_failed"` and no database detail.
5. If the schema is ready and both updates succeed, returns `reconciliationStatus: "completed"` with the two change counts.

The preflight is one additional D1 read. The worst-case query count per cron invocation is three (one schema read plus two updates), which is well below the documented D1 Free limit of 50 queries per Worker invocation.

### 1.4 Repeated cron behavior

Repeated runs are intentionally harmless. The SQL is conditional, not time-based mutation of terminal rows. The new Node test runs the handler twice against a fake D1 and asserts the second run reports zero changes for both phases. A new SQLite test executes the same two updates twice and asserts the same result against real SQLite triggers.

### 1.5 Error behavior

- A missing D1 binding still throws. That is a deployment configuration error and is covered by the existing test.
- Schema and database errors do not throw from the scheduled handler. They return a sanitized status and log only `SCHEDULED_RECONCILIATION_<STATUS>`.
- A failed reconciliation does not release capacity and does not activate a provider. The next cron run retries naturally.
- If phase one succeeds and phase two fails, the phase-one releases persist. The next run continues from the current database state. The returned counts are intentionally conservative and should not be treated as an audit ledger.

### 1.6 Cost and plan envelope

Official pages accessed on 2026-12-05:

- Workers Free: 100,000 requests/day, 10 ms CPU, 5 Cron Triggers per account.
  <https://developers.cloudflare.com/workers/platform/limits/>
- D1 Free: 5 million rows read/day, 100,000 rows written/day, 5 GB storage, 10 databases, 50 queries per Worker invocation. Daily limits reset at 00:00 UTC and queries fail when exceeded.
  <https://developers.cloudflare.com/d1/platform/pricing/>
  <https://developers.cloudflare.com/d1/platform/limits/>
  <https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/>

A five-minute cron is 288 invocations per day. Even if every invocation performed its two updates and the schema read, that is 864 D1 queries per day, far below the documented per-invocation and daily request envelopes. Row writes are normally zero; the bounded worst case is ten reservation updates per run, plus trigger and index writes. The exact row-write cost must be measured in staging before relying on a worst-case number.

### 1.7 Residual risks

- The preflight validates the columns used by reconciliation, but not the trigger bodies or the `provider_quota_windows` / `provider_controls` tables. A partial migration that leaves a trigger or a referenced table missing is still caught when the update throws `no such table` or `no such column` and is classified as `schema_not_ready`.
- `scheduledTime` is used as the reconciliation clock. A severe clock skew between the cron scheduler and D1 row timestamps could affect the two-minute threshold. Cloudflare controls both times; this is a low residual risk.
- Reconciliation does not refresh provider quota evidence or billing state. Those remain separate owner-verified inputs, and no provider is active.
- The cron is present only in `wrangler.example.toml`. No Worker script is deployed, so no cron is currently running in the account.

## 2. Provider evidence notes

These notes record what the official public pages currently say. They do **not** prove this account's plan, remaining quota, billing state, card state, or regional access. The registry therefore remains unchanged: `providers: []` and all four discovery entries remain `BILLING_RISK` with `officialEvidence: []`.

| Provider | What official public documentation substantiates | What remains unverified for this account | Decision |
|---|---|---|---|
| Groq | A Free tier exists. The published rate table is explicitly the base limits for the Developer plan; exact organization limits are shown on the account Limits page. Upgrading from Free to Developer requires a valid payment method. | Exact Free-tier limits, whether the account has ever added a payment method, and model availability in the owner's region. | Keep `BILLING_RISK` |
| Google Gemini API | A Free tier exists for selected models. Free-tier content is used to improve Google products; Paid-tier content is not. Algeria appears in the official available-regions list. | Exact model and project quotas, AI Studio verification requirements, billing/card state, and whether the owner accepts free-tier data use. | Keep `BILLING_RISK` |
| OpenRouter | `:free` model IDs have $0 model pricing and do not require a credit purchase. Free variants are limited to 20 requests/minute and 50 requests/day; the daily cap rises to 1,000 only after buying $10 of credits. Failed attempts count. One key can reach free and paid models. `openrouter/free` is a routing alias. | Exact `:free` model allowlist, whether the account has credits or a payment method, and whether provider routing can be constrained. | Keep `BILLING_RISK` |
| Cloudflare Workers AI | Workers AI includes 10,000 Neurons/day on Workers Free, resets at 00:00 UTC, and overage requires Workers Paid. `@cf/zai-org/glm-4.7-flash` is explicitly listed as remaining available on Workers Free. Standard inference has a zero-data-retention/no-training commitment, with exceptions for stateful, logging, or caching features. | The account's actual plan, card state, live Neuron usage, model availability, and staging D1 state. | Keep `BILLING_RISK` |

### 2.1 Groq

- The rate-limits page says the published table is the base limits for the Developer plan and that exact limits are shown on the account Limits page. It must not be read as a Free-tier quota.
- The billing FAQ says upgrading from Free to Developer requires a valid payment method (credit card, US bank account, or SEPA debit account).
- Official sources:
  - <https://console.groq.com/docs/rate-limits>
  - <https://console.groq.com/docs/billing-faqs>

### 2.2 Google Gemini API and free-tier data use

- The pricing page marks the Free tier as "Free of charge" and says free-tier content is "Used to improve our products: Yes"; the Paid tier says "No".
- The additional terms say unpaid services, including unpaid Gemini API quota, may use submitted content to improve Google products. Paid services are treated differently.
- The available-regions page lists Algeria. The page was last updated 2026-04-28 UTC.
- The rate-limits page says Free-tier limits vary by model and project and that actual values are shown in AI Studio. It also says moving to a paid tier requires setting up billing in AI Studio.
- This project's gateway currently accepts only `dataClassification: "PUBLIC"`. That reduces the sensitivity of the payload but does not remove the free-tier data-use consideration. The owner must explicitly accept that public prompts sent to the Gemini free tier may be used to improve Google products, or the provider must stay quarantined.
- Official sources:
  - <https://ai.google.dev/gemini-api/docs/pricing>
  - <https://ai.google.dev/gemini-api/docs/rate-limits>
  - <https://ai.google.dev/gemini-api/docs/available-regions>
  - <https://ai.google.dev/gemini-api/docs/terms>

### 2.3 OpenRouter

- The free-models page says every model on the page has $0 model pricing; `:free` variants do not require a credit purchase, while other $0 models can still require a funded account.
- Free variants are capped at 20 requests/minute and 50 requests/day. The cap rises to 1,000/day only after the account has bought $10 of credits. Failed attempts count toward the daily cap.
- One API key works for free and paid models. The `openrouter/free` alias routes each request to a free model; this project would require an explicit server-side `:free` allowlist instead of a routing alias.
- Official sources:
  - <https://openrouter.ai/collections/free-models>
  - <https://openrouter.ai/pricing>

### 2.4 Cloudflare Workers AI

- Workers AI includes 10,000 Neurons/day on Workers Free. If the account exceeds the free allocation, further operations fail; using more requires Workers Paid.
- The 2026-07-28 changelog lists `@cf/zai-org/glm-4.7-flash` among models that remain available on Workers Free, while other models require Workers Paid.
- The data-usage page states zero data retention for standard inference requests and no training on Customer Content, subject to limited safety/security/legal exceptions and stateful features. Prompts and outputs must not be logged or cached by this project.
- Official sources:
  - <https://developers.cloudflare.com/workers-ai/platform/pricing/>
  - <https://developers.cloudflare.com/workers-ai/platform/data-usage/>
  - <https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/>
  - <https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/>

### 2.5 Registry state

`registry/providers.json` is intentionally unchanged:

- `providers` is still `[]`.
- Every discovery entry is still `BILLING_RISK`.
- Every `officialEvidence` array is still empty.
- No model, adapter, API key, quota number, billing approval, or human approval was added.

## 3. Adapter scaffolding

`src/provider-adapters.js` adds a server-side contract only:

- `createDisabledAdapter()` returns an adapter whose `complete()` always throws `LIVE_CONNECTORS_DISABLED` with `dispatchState: "not_sent"`.
- `createDisabledAdapters()` preserves the existing worker behavior: any non-empty adapter ID resolves to a disabled adapter, and an empty or non-string ID resolves to `null`.
- `createAdapterRegistry(entries)` builds a frozen server-side allowlist. Unknown IDs resolve to `null`, so the gateway skips the candidate rather than falling back to a different adapter. Duplicate or invalid IDs and adapters without `complete()` are rejected at construction.

The module contains no `fetch`, no endpoint, no model ID, and no secret handling. `worker/index.js` imports the disabled factory and still passes `createDisabledAdapters()` to the gateway. No live adapter is registered or reachable.

## 4. Maintenance cadence

The existing cadence is preserved:

```toml
[triggers]
crons = ["*/5 * * * *"]
```

Rationale:

- Five minutes is 288 invocations/day, well inside the Workers Free request envelope.
- Each run performs at most one schema read and two bounded updates.
- The two-minute pre-dispatch threshold and the thirty-minute post-dispatch threshold make a five-minute check appropriate. A one-minute cron would multiply invocations fivefold without improving safety.
- This is database maintenance. It does not call an AI model, does not poll provider quotas, and does not consume model free-tier quotas.
- Cloudflare Cron can only invoke the Worker's `scheduled()` handler. It cannot run OpenHands coding tasks, shell commands, or autonomous agent sessions.

No deployment was performed. `wrangler.example.toml` remains a staging template only.

## 5. Automatic vs owner-side steps

### Automatic in this repository

- Fail-closed free-only eligibility checks in `src/free-only-guard.js`.
- Server-side candidate selection and disabled adapters in `worker/index.js`.
- Bounded, idempotent stale-reservation reconciliation.
- Read-only schema preflight and sanitized reconciliation statuses.
- Registry schema/evidence validation with `npm run registry:check`.
- Node, SQLite migration, and concurrency tests in CI.
- Weekly registry audit workflow (structure and expiry only; it does not fetch provider pages).

### Owner-side only

- Confirm the Cloudflare account is on Workers Free with no payment method, no Workers Paid, and no auto-recharge.
- Confirm the staging D1 UUID in the Cloudflare dashboard and apply migrations to the staging database only.
- Deploy the Worker from the owner's Cloudflare session; this repository does not deploy.
- Configure non-secret OIDC variables (`OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL`, `OIDC_ALLOWED_SUBJECTS`, `OIDC_ALLOWED_CLIENT_IDS`) in the dashboard.
- Create provider API keys and store them as Worker secrets in the owner's session. Never paste an API key into chat, an issue, a PR, a commit, or a client app.
- Verify each provider's current account plan, remaining quota, reset time, card/payment state, and regional availability.
- Provide dated official evidence for pricing, quota, and billing, then explicitly approve a provider. Human approval remains a manual owner action.
- Accept or reject the Gemini free-tier data-use terms. Do not activate Gemini while that choice is unresolved.

## 6. Exact owner-side proof required before changing any status

### Groq

1. Account Limits page showing the current Free-tier RPM/RPD/TPM/TPD values for the intended model.
2. Billing page showing no payment method, no Developer plan, and no auto-recharge.
3. Dated official pricing/quota/billing URLs covering the intended model and region.
4. Confirmation that the model is available to this account in the owner's region.

### Google Gemini API

1. AI Studio project page showing the Free tier and the intended model's exact quota.
2. Billing page showing no active billing account and no card.
3. Confirmation that any project verification requirement is satisfied.
4. Explicit written acceptance of the free-tier data-use policy, or a decision to keep Gemini quarantined.
5. Dated official pricing/quota/region/terms URLs.

### OpenRouter

1. Account page showing no purchased credits and no payment method.
2. Exact `:free` model IDs approved for the server allowlist; no `openrouter/free` alias and no paid model.
3. Current free-variant limits confirmed as 20 requests/minute and 50 requests/day.
4. Confirmation that provider routing cannot silently select a paid model or a different family.

### Cloudflare Workers AI

1. Cloudflare dashboard showing Workers Free, no Workers Paid, no payment method, and no auto-recharge.
2. Live Workers AI dashboard showing the daily Neuron allocation and current usage.
3. Confirmation that `@cf/zai-org/glm-4.7-flash` is available to this account and that no paid-only model is selected.
4. Confirmation that stateful features, request logging, and output caching remain disabled.
5. Staging D1 schema state and the exact migrations applied; production D1 must remain untouched.

## 7. Blockers and non-actions

- No provider was activated or called.
- No API key, token, or secret was requested, read, printed, or committed.
- No provider API call was made.
- No D1 write or migration was executed.
- No Worker was deployed and no binding or secret was changed.
- No GitHub Environment or repository secret was changed.
- No billing, plan, or Cloudflare account setting was changed.
- No merge, release, or production change was made.

The remaining blocker is owner-side account evidence, not code. The smallest next safe step is for the owner to provide dated screenshots or exported text from the account pages listed in section 6, with secrets and account identifiers redacted. Only then can one provider be considered for `FREE_WITH_RESTRICTIONS` or `VERIFIED_FREE`.

## 8. Verification results

Run on the feature branch after the changes:

```text
npm test                 128 pass, 0 fail
npm run check            pass
npm run registry:check   Registry valid. Active providers: 0 | Discovery queue: 4 | Default: BILLING_RISK
python3 tests/test_quota_migration.py       47 tests, OK
python3 tests/test_quota_concurrency.py     1 test, OK
```

These are local/offline results. They do not prove a live D1 integration, a deployed Worker, a Cloudflare account state, or any provider account state.
