# MatchBrief — product and engineering overview

MatchBrief is a global B2B marketplace for business-service and software projects. The product is a **matching workflow**, not a generic directory, auction, lead list or agency.

## The buyer journey

1. A buyer creates an account and opens the brief wizard.
2. The buyer chooses a category, capabilities, budget band, delivery timeline, coverage mode, region, language and start window.
3. The buyer writes a short project summary and explicitly consents to contact sharing after a future intro approval.
4. The deterministic engine scores verified providers and returns **up to three** matches.
5. Each match shows its score breakdown, plain-language reasons and uncertainties.
6. A provider can express interest in the anonymised brief.
7. The buyer approves or declines the specific intro.
8. Contact details are shared only after approval, and the event is audited.

## The provider journey

1. Create a provider account.
2. Submit a private profile: company details, categories, capabilities, budget bands, timelines, coverage, regions, languages, availability, team size and founding year.
3. Wait for verification. Pending profiles are not in the public directory and do not receive opportunities.
4. After verification, receive anonymised briefs that match the profile.
5. Express interest using the plan allowance.
6. See buyer contact details only after that buyer approves the intro.

## Matching model

The engine is deterministic and explainable. It uses no model call and no external data source.

| Signal | Max points | Notes |
| --- | --- | --- |
| Category | gate | Provider must list the buyer's category. |
| Capability overlap | 30 | Share of requested capabilities the provider lists; at least one is required. |
| Budget band | 20 | Full for exact band, 12 for an adjacent band. |
| Timeline | 15 | 15 exact, 10 flexible, 8 adjacent. |
| Coverage | 15 | Remote global, regional, hybrid or onsite, checked against regions. |
| Language | 10 | Full for exact language, 4 for an English fallback. |
| Availability | 5 | Provider must be able to start by the requested window. |
| Verification | 5 | Only verified providers are eligible. |

Tie-break is deterministic: higher score first, then provider ID ascending. The same brief and provider set always produce the same result. A paid plan never changes the score, the order or eligibility.

## Neon staging backend

The current staging path uses Neon Managed Auth plus the Neon Data API
(PostgREST-compatible) against a separate `matchbrief` PostgreSQL schema. It
uses the child branch `matchbrief-staging` (`br-broad-dream-bhmo7ajm`), not the
default AIVendorMap branch `br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol`.
The child branch endpoint is `ep-lucky-shape-bhptx11e`. Remote Auth, the Data
API and the `matchbrief` schema are present there, but the static Render preview
still serves parent commit `52a44d1`, so PR #61 is not deployed. The browser
receives only public URLs and `PAYMENT_ENABLED: false`. It never receives
`DATABASE_URL`, a Neon API key or a service-role token.

All writes go through `SECURITY DEFINER` RPCs that use `auth.user_id()` as the
only identity source. RLS is default deny. Provider opportunities are
anonymised and contain structured fields only; the buyer-written title and
summary stay private. Contact details are released only after the buyer
approves a specific intro.

See [NEON_STAGING.md](NEON_STAGING.md) for the runbook, the startup
configuration validation, the environment status banner and the manual staging
verification steps. The Arabic counterpart is
[NEON_STAGING_AR.md](NEON_STAGING_AR.md).

## Pages

| Page | Purpose |
| --- | --- |
| `index.html` | Landing page, value proposition, how it works, categories, plans, FAQ preview. |
| `buyer-request.html` | Four-step brief wizard plus match results. |
| `providers.html` | Verified provider directory with filters. |
| `provider.html` | Public provider profile; no contact details. |
| `provider-onboarding.html` | Private provider profile submission and verification status. |
| `sign-in.html`, `sign-up.html`, `forgot-password.html`, `reset-password.html` | Authentication flows. |
| `buyer-dashboard.html` | Buyer briefs, matches, intros, exports and deletion. |
| `provider-dashboard.html` | Anonymised opportunities, plan allowance, contact unlock state. |
| `pricing.html` | Provider plan hypotheses; billing disabled. |
| `faq.html`, `terms.html`, `privacy.html`, `security.html`, `contact.html` | Trust and legal surfaces. |
| `admin.html` | Role-gated moderation foundations. |
| `404.html` | Not-found page. |

## Code map

- `marketplace/js/schemas.js` — categories, capabilities, enums, plans and disclaimers.
- `marketplace/js/validation.js` — runtime validators, normalizers, rate limiter, spam and duplicate detection.
- `marketplace/js/matching.js` — deterministic scoring, explanations and public provider projection.
- `marketplace/js/permissions.js` — permission helpers, contact stripping, anonymised brief projection and ownership checks.
- `marketplace/js/config.js` — public runtime config, startup validation, fail-closed mode resolution and the environment status used by the banner.
- `marketplace/js/neon-auth.js` — Neon Managed Auth client. Keeps the JWT in memory; no browser secret.
- `marketplace/js/neon-data.js` — Neon Data API / PostgREST-compatible client.
- `marketplace/js/neon-store.js` — Neon repository adapter. Fails closed; no demo fallback.
- `marketplace/js/store.js` — local demo repository with the same privacy rules.
- `marketplace/js/appwrite.js` — legacy browser REST client. No API key.
- `marketplace/js/appwrite-store.js` — legacy fail-closed repository contract.
- `marketplace/js/layout.js` — shared header/footer, pilot/demo banners, modal, toast and accessible DOM helpers.
- `marketplace/js/page-*.js` — page controllers.
- `marketplace/neon/migrations/0001_matchbrief_schema.sql` — idempotent `matchbrief` schema, RLS, grants and RPCs.
- `marketplace/neon/runtime-config.example.js` — public browser config example; no secrets.
- `marketplace/tests/neon-*.test.js` — adapter, config and PGlite RLS tests.
- `marketplace/tests/neon-e2e.test.js` — real client modules against the real RPCs in PGlite, from anonymous access to contact release.
- `marketplace/tests/client-config.test.js` — startup validation, environment states and the public-config guard.
- `marketplace/tests/neon-security.test.js` — search_path, grants, RLS policies, hostile RPC arguments and self-service escalation checks against the real migration.
- `marketplace/tests/neon-query-guard.test.js` — operator, identifier and value allowlists in the Data API adapter.
- `scripts/check-marketplace-public-config.mjs` — CI guard that rejects credential shapes in the public bundle.
- `marketplace/appwrite/schema.json` — legacy separate MatchBrief database schema.
- `marketplace/functions/matchbrief-api/` — legacy protected function for matching, intro approval and moderation.
- `scripts/build-marketplace-functions.mjs` — copies the pure core into the legacy function bundle.
- `scripts/provision-matchbrief-appwrite.mjs` — legacy optional additive provisioning, dry-run by default.

## What is intentionally out of scope

- No bidding, auction or public price competition.
- No buyer checkout or buyer subscription.
- No sale of buyer contact details.
- No mass email, scraping or purchased lists.
- No AI model provider call for matching.
- No claim that MatchBrief certifies or guarantees a provider.
- No use of the AI Council database or `council-core` tables.

## Current status

The UI and core logic are implemented and tested. The backend is not provisioned. The production path is fail-closed until a separate MatchBrief database, protected function and free-tier quotas are verified.

See:

- [Architecture](ARCHITECTURE.md)
- [Security](SECURITY.md)
- [الأمان (العربية)](SECURITY_AR.md)
- [Deployment](DEPLOYMENT.md)
- [Free-tier quotas](FREE_TIER_QUOTAS.md)
- [Payments blocker](PAYMENTS_BLOCKER.md)
- [Testing](TESTING.md)
- [Neon staging runbook](NEON_STAGING.md)
- [دليل تكامل الواجهة مع Neon](NEON_STAGING_AR.md)
- [Appwrite schema](APPWRITE_SCHEMA.md)
- [Arabic overview](README_AR.md)
