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

Tie-break is deterministic: higher score first, then provider ID ascending. The same brief and provider set always produce the same result.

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
- `marketplace/js/permissions.js` — Appwrite permission helpers, contact stripping and ownership checks.
- `marketplace/js/store.js` — local demo repository with the same privacy rules.
- `marketplace/js/appwrite.js` — browser REST client. No API key.
- `marketplace/js/appwrite-store.js` — fail-closed production repository contract.
- `marketplace/js/layout.js` — shared header/footer, modal, toast and accessible DOM helpers.
- `marketplace/js/page-*.js` — page controllers.
- `marketplace/appwrite/schema.json` — separate MatchBrief database schema.
- `marketplace/functions/matchbrief-api/` — protected function for matching, intro approval and moderation.
- `scripts/build-marketplace-functions.mjs` — copies the pure core into the function bundle.
- `scripts/provision-matchbrief-appwrite.mjs` — optional additive provisioning, dry-run by default.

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
- [Deployment](DEPLOYMENT.md)
- [Free-tier quotas](FREE_TIER_QUOTAS.md)
- [Payments blocker](PAYMENTS_BLOCKER.md)
- [Testing](TESTING.md)
- [Appwrite schema](APPWRITE_SCHEMA.md)
- [Arabic overview](README_AR.md)
