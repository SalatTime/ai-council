# Tavily Researcher Free — search-provider candidate research and quarantine

**Date:** 2026-12-07
**Branch:** `chore/tavily-search-candidate-quarantine`
**Status:** Draft review only. Tavily remains disabled and quarantined. No provider API was called, no account state was verified, no quota window was created, no D1 migration was executed, no secret was added, and no Worker was deployed.

## 1. Scope

This review evaluates Tavily Researcher Free as the first search-provider candidate under the owner's explicitly authorized `PUBLIC_SEARCH_QUERY` exception. It also records a short survey of other search APIs against the strict no-card, no-paid-path, no-autorecharge requirement.

The exception permits only a generic public search query of at most 512 characters. It never permits full prompts, personal, sensitive, confidential or internal research data, source code, credentials or secrets. A suspicious query must be rejected before dispatch, and the raw query must never be logged.

## 2. Official Tavily evidence (checked 2026-12-07)

| Claim | Verbatim evidence | Official source |
|---|---|---|
| Free plan and monthly credits | "1,000 API credits / month" and "No credit card required" | <https://www.tavily.com/pricing> |
| Monthly reset | "Your API credits reset on the first day of each month, regardless of the billing date." | <https://www.tavily.com/pricing> |
| Exhaustion behavior | "If you exhaust your monthly credits, requests will stop until your credits reset or you upgrade to a paid plan." | <https://www.tavily.com/pricing> |
| No charge unless pay-as-you-go is enabled | "The free Researcher plan includes 1,000 credits per month, needs no credit card, and won’t charge you unless you turn on pay-as-you-go." | <https://help.tavily.com/articles/8298987937-billing-credits-usage-limits> |
| Per-request credit cost | "Basic Search (`basic`): Each request costs 1 API credit." and "Advanced Search (`advanced`): Each request costs 2 API credits." | <https://docs.tavily.com/documentation/api-credits> |
| Privacy policy date | "Last updated: November 24, 2025" | <https://www.tavily.com/privacy> |
| Query improvement use | "we may use certain portions of your query data to improve our responses to future queries." | <https://www.tavily.com/privacy> |
| Third-party index sharing | "We may share your query data with third-party search index providers (e.g., Google) in limited situations where our own search index is unable to retrieve the requested content in response to your query." | <https://www.tavily.com/privacy> |

### 2.1 What is verified

- The public Researcher plan is advertised as free, with 1,000 API credits per month and no credit card.
- Credits reset monthly.
- Exhausted credits stop requests until reset or upgrade.
- The Help Center says the account is not charged unless pay-as-you-go is turned on.
- A basic search costs 1 credit; an advanced search costs 2.
- The privacy policy permits query-data use to improve future responses and limited sharing with third-party search index providers.

### 2.2 What is not verified for this account

- The exact plan and remaining credits.
- The next reset time.
- Whether the pay-as-you-go toggle is off.
- Whether a $0 spend lock or equivalent hard stop exists at the account level.
- Whether the account has ever added a payment method.
- Whether the API key exists and which secret binding name is configured.
- Regional availability and model/endpoint access.
- Whether the current ledger can enforce a hard stop at exactly 1,000 Tavily credits.

No account access is claimed. These are owner-side proofs, not public-document facts.

## 3. Architecture blockers

### 3.1 Credit quota unit is not supported

The quota ledger and dispatch guard accept only `tokens` and `micro_neurons`:

- `src/free-only-guard.js` denies any other `quotaUnit` with `QUOTA_UNIT_UNKNOWN`.
- `migrations/0009_resource_quota_units.sql` constrains `quota_unit` to `('tokens', 'micro_neurons')`.
- `src/free-only-gateway.js` estimates usage in tokens and converts to the selected unit.

Tavily bills in API credits, not tokens. A basic search is 1 credit and an advanced search is 2. There is no safe way to map the gateway's token estimate to Tavily credits without a new quota unit and a verified per-request credit model. Adding a fake token window would not prove a hard stop at 1,000 credits.

### 3.2 No fresh Tavily quota evidence source

The guard requires fresh `checkedAt`/`validUntil` evidence from `provider_api`, `provider_dashboard`, or `documented_limit_with_local_counter`. There is no Tavily account API integration, no dashboard ingestion, and no local counter that maps Tavily credits. A snapshot with missing or stale evidence is denied as `QUOTA_STATE_UNKNOWN` or `QUOTA_EVIDENCE_STALE`.

### 3.3 Pay-as-you-go and spend lock are account-side

The Help Center says the free plan will not charge unless pay-as-you-go is turned on. The repository cannot verify that toggle or enforce an account-level $0 spend lock. Without that proof, a code-only hard stop is not credible.

### 3.4 Privacy uncertainty remains visible

Tavily may use portions of query data to improve future responses and may share query data with third-party search index providers. The owner's exception authorizes disclosure of a generic public query to a search provider, but it does not establish zero retention or enumerate every downstream index provider. This uncertainty must remain visible to users and must not be described as zero retention.

### 3.5 Migration numbering conflict

The staging migrator rejects a numbered migration gap with `GITHUB_MIGRATION_SEQUENCE_GAP` (`worker/staging-migrator-migrations.js` and `tests/staging-migrator.test.js`). Main currently ends at `0011_groq_public_search_exception.sql`. Open draft PR #26 already proposes `migrations/0012_cloudflare_workers_ai_candidate.sql`.

- Adding `0012_tavily_search_candidate_quarantine.sql` on main would collide with PR #26 if it merges.
- Adding `0013_tavily_search_candidate_quarantine.sql` without `0012` would break the migrator's contiguous-sequence rule.

For that reason this change adds registry quarantine metadata and a non-executable adapter, but no D1 migration and no quota window. The numbering conflict must be resolved before a Tavily D1 quarantine row is seeded.

## 4. Additional no-card / no-paid-path search API survey

This is a research screen, not an approval. Secondary comparison pages are not treated as proof.

| Candidate | Official evidence found | Decision |
|---|---|---|
| Tavily Researcher | 1,000 credits/month, no card, monthly reset, exhaustion stops requests; privacy allows query improvement and third-party index sharing | Keep quarantined; architecture cannot prove the 1,000-credit hard stop or the pay-as-you-go toggle |
| Brave Search API | "A credit card is required to activate a plan"; query records retained "for a maximum of 90 days" | Reject: card required and retention exceeds the strict requirement |
| Mojeek Search API | "A bank card is required to open an account however no automatic payments are processed and you can cancel anytime." | Reject: bank card required |
| Marginalia Search API | Free non-commercial key by email; `public` key has a shared rate limit; content under CC-BY-NC-SA 4.0; paid non-commercial key is optional | Research candidate only; non-commercial license, shared rate limit, and commercial-use terms need review |
| SearXNG | Official JSON API exists; "many public instances have these formats disabled"; self-hosting avoids vendor keys and billing | Research candidate only; requires hosting/ops, and upstream engine terms and privacy still apply |
| Exa | "$10 credits a month plus a $10 bonus, no payment method required" | Reject as a strict no-paid-path candidate; a paid path exists and free credits are dollar credits, not a hard request cap |
| Jina Reader / Search | "Reader is free for basic usage"; "Supplying an API key raises the rate limit and charges tokens based on content length." | Reject as a strict no-paid-path candidate; paid path exists and Reader fetches a URL rather than providing a general search index |
| LangSearch | Official GitHub README says "Free Web Search API" and "$0 · Every supported Web Search feature · No credit card required."; "Your account has a daily allowance that automatically resets at 00:00 UTC." | Research candidate only; the daily token allowance, privacy terms, and current pricing-page free plan are not verified |
| Linkup | Official quickstart says "Create a Linkup account for free to get your API key." | Unverified; card requirement, free-credit terms, retention, and paid path need official confirmation |
| DuckDuckGo Instant Answer API | No current official API page was reachable; `https://duckduckgo.com/api` redirected to a search page | No official source found; do not use |
| Stract | The `stract-api.com` product is a document-extraction service, not the open-source web search index; no official search-API terms verified | No official source found; do not use |

### 4.1 Exact research gaps

- No additional search API was proven to be simultaneously no-card, no-paid-path, no-autorecharge, zero-retention, and quota-enforceable by the current ledger.
- Marginalia is the closest no-card option, but its non-commercial license and shared public-key limit are unresolved.
- SearXNG is the closest self-controlled option, but it is infrastructure, not a hosted provider with a vendor quota.
- LangSearch advertises no card, but its free daily allowance and privacy terms are not documented on the pricing page reviewed.

## 5. Implementation in this change

### 5.1 Registry quarantine metadata

`registry/providers.json` adds a `tavily` discovery entry with:

- `status: "BILLING_RISK"`.
- `officialEvidence: []`.
- Dated `discoverySources` for the pricing, Help Center, credits documentation, and privacy policy.
- A `quarantine` object with `dispatchEnabled: false`, `networkAdapterEnabled: false`, `quotaWindowCreated: false`, `apiKeyStored: false`, `envSecretName: "TAVILY_API_KEY"`, `allowedDataClassification: "PUBLIC_SEARCH_QUERY"`, `maxQueryCharacters: 512`, monthly credit metadata, and explicit blockers.

No active provider, human approval, billing verification, quota verification, model allowlist, or quota window is added.

### 5.2 Non-executable safe adapter

`src/tavily-search-candidate.js` adds:

- `MAX_TAVILY_SEARCH_QUERY_CHARS = 512`.
- `sanitizeTavilyCandidateQuery(value)`, which first applies the shared `sanitizePublicSearchQuery` checks and then rejects URLs, bare domains, IP addresses, emails, phone-like sequences, tokens/secrets, personal identifiers, sensitive topics, and code/config markers.
- `createTavilySearchCandidateAdapter()`, which validates the adapter input shape, validates the query, and then always throws `TAVILY_CANDIDATE_QUARANTINED_NO_DISPATCH` with `dispatchState: "not_sent"` before any network work.
- `TAVILY_CANDIDATE` and `TAVILY_CANDIDATE_BLOCKERS` metadata.

The adapter contains no `fetch`, no endpoint, no environment read, no model inference, no logging, and no fallback. It is not imported or registered by `worker/index.js`, so even a mistaken database row could not reach it.

### 5.3 Tests

`tests/tavily-search-candidate.test.js` adds 14 tests covering:

- The 512-character boundary.
- Rejection of URLs, bare domains, IP addresses, emails, phone-like sequences, tokens, personal identifiers, sensitive topics, and code/config markers.
- Rejection and redaction before network work.
- No raw-query logging.
- No provider dispatch when billing or quota state is unknown.
- Quota exhaustion as a hard stop.
- No paid fallback after a quarantined adapter outcome.
- Registry quarantine metadata and absence of verified evidence.
- No Worker wiring.
- Contiguous migrations and no Tavily migration or quota window.

### 5.4 No migration

No SQL migration is added. Section 3.5 records the exact reason: PR #26 reserves `0012`, and the migrator rejects a gap. The registry entry is the metadata/quarantine schema of record until that conflict is resolved.

## 6. Provider PR audit (read-only)

| PR | State | Branch | Notes |
|---|---|---|---|
| #6 | MERGED 2026-12-06T00:41:20Z | `setup/free-only-provider-onboarding-phase1` | Provider onboarding audit, safe adapter contract, reconciliation guard. Not changed. |
| #8 | OPEN DRAFT | `chore/pause-gemini-until-privacy-compliant` | Pauses Gemini autopilot. Not changed. |
| #26 | OPEN DRAFT | `chore/cloudflare-workers-ai-quarantined-candidate` (base `fix/reliability-adversarial-review`) | Cloudflare Workers AI metadata draft, including `migrations/0012_cloudflare_workers_ai_candidate.sql`. Not changed. |
| #39 | OPEN DRAFT | `platform/appwrite-free-tier-pilot` (base `integration/pr35-pr37-preservation`) | Appwrite Free hosting pilot. Not changed. |

Existing provider activation states were not modified.

## 7. Verification

Local commands run on the feature branch:

```text
npm test
npm run check
npm run registry:check
python3 tests/test_quota_migration.py
python3 tests/test_quota_concurrency.py
```

Results are recorded in the pull request. They are local/offline results and do not prove a live D1 integration, a deployed Worker, a Cloudflare account state, or any provider account state.

## 8. Non-actions

- No provider API was called.
- No API key, token, or secret was requested, read, printed, or committed.
- No account access was attempted or claimed.
- No provider was activated or human-approved.
- No billing, quota, or pay-as-you-go state was verified.
- No quota window was created.
- No D1 write, migration, or production change was executed.
- No Worker was deployed.
- No existing provider PR was changed.
- No merge or release was performed.
