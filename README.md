# MatchBrief

**Brief once. Meet the right providers.**

MatchBrief is a global, cross-industry B2B marketplace for business-service and software projects. Buyers submit a structured brief; a deterministic, explainable rules engine returns up to three verified provider matches; provider contact details stay hidden until a buyer explicitly approves a specific intro.

> **Pilot status:** this repository contains the product UI, matching engine, validation, privacy model, tests and backend integration scaffolding. No MatchBrief backend has been provisioned, no Appwrite site has been repurposed, no payment provider is connected and nothing has been deployed to production.

## Why this product

Small teams and growing organisations need specialist service providers but do not want an auction, a lead list or a black-box ranking. MatchBrief makes the buying signal explicit:

- Buyers describe the work once using a structured brief.
- Matching uses category, capabilities, budget band, timeline, coverage, region, language, availability and verification.
- Every match explains its score and its uncertainties.
- Providers see an anonymised brief and can express interest.
- Buyer contact details are released only after a specific buyer-approved intro.
- Buyers pay nothing; providers can start free and upgrade later for more opportunity volume.

Matched providers are independent businesses. MatchBrief is not a party to any contract and does not guarantee sales, results or outcomes.

## What is in this repository

| Area | Location |
| --- | --- |
| MatchBrief static site (19 pages) | [`marketplace/`](marketplace/) |
| Matching engine | [`marketplace/js/matching.js`](marketplace/js/matching.js) |
| Validation and anti-spam | [`marketplace/js/validation.js`](marketplace/js/validation.js) |
| Privacy projections and permission helpers | [`marketplace/js/permissions.js`](marketplace/js/permissions.js) |
| Local demo repository | [`marketplace/js/store.js`](marketplace/js/store.js) |
| Appwrite REST client | [`marketplace/js/appwrite.js`](marketplace/js/appwrite.js) |
| Fail-closed Appwrite repository | [`marketplace/js/appwrite-store.js`](marketplace/js/appwrite-store.js) |
| Protected function source | [`marketplace/functions/matchbrief-api/`](marketplace/functions/matchbrief-api/) |
| Separate MatchBrief schema | [`marketplace/appwrite/schema.json`](marketplace/appwrite/schema.json) |
| Optional additive provisioning script | [`scripts/provision-matchbrief-appwrite.mjs`](scripts/provision-matchbrief-appwrite.mjs) |
| Tests | [`marketplace/tests/`](marketplace/tests/) |
| English docs | [`docs/matchbrief/README.md`](docs/matchbrief/README.md) |
| Arabic docs | [`docs/matchbrief/README_AR.md`](docs/matchbrief/README_AR.md) |

## Run the local preview

The preview is a development convenience, not the product proposition. It uses fictitious demo data and stores it in the browser.

```sh
python3 -m http.server 4173 --directory marketplace
```

Open `http://localhost:4173`. The demo banner is shown on every page. No remote account is created and no remote database is written.

Useful demo paths:

1. Landing page → **Submit a brief**.
2. **Buyer demo** on the sign-in page → submit a brief → see up to three explained matches.
3. **Provider demo** → open the provider dashboard → express interest in an anonymised opportunity.
4. Switch back to the buyer demo → approve the intro → the provider demo can then see the buyer-approved contact record.

## Tests and checks

```sh
npm test                          # all repository tests, including marketplace
npm run marketplace:test          # marketplace suite only
npm run marketplace:check         # syntax-check marketplace JavaScript
npm run marketplace:build:functions
```

The marketplace suite covers deterministic matching, validation, privacy projections, ownership checks, cross-account rejection, rate limiting, spam handling, audit events, schema permissions, Appwrite fail-closed behaviour, responsive CSS breakpoints, accessibility semantics, SEO metadata and secret scans.

## Backend design

The production reference uses **Appwrite** only when a separate MatchBrief project/database and the free-tier quotas have been verified.

- Database: `matchbrief` only. Never the AI Council / `council-core` database.
- Collections: all prefixed `mb_` and documented in [`marketplace/appwrite/schema.json`](marketplace/appwrite/schema.json).
- Public directory: `mb_provider_directory`, public read, server-written only.
- Buyer brief: `mb_buyer_requests`, no contact fields.
- Buyer contact: `mb_request_contacts`, owner-only.
- Matches: `mb_matches`, buyer-only.
- Provider opportunities: `mb_provider_opportunities`, anonymised, no contact fields.
- Intro requests and approved shares: separate collections; shares are server-written with read permission only for the buyer and the approved provider.
- Audit log and rate limits: server-written only.
- Matching, intro approval and moderation run in the protected `matchbrief-api` function, behind explicit server-side environment switches.
- If the function is not verified, the client fails closed: it does not submit a brief to providers and does not release contact details.

See [Deployment](docs/matchbrief/DEPLOYMENT.md) and [Security](docs/matchbrief/SECURITY.md).

## Payments

`PAYMENT_ENABLED` is `false` by default. The provider plan page is a pricing hypothesis, not a live offer. There is no checkout, no card field, no charge, no automatic renewal and no billing provider call. A manual pilot workflow is described in [Payments blocker](docs/matchbrief/PAYMENTS_BLOCKER.md); it must not be activated until legal, tax and payout eligibility review is complete.

## Free-tier and hosting constraints

- No paid hosting, paid API or paid data source is used by this repository.
- No Appwrite resources have been created by this work.
- The current Appwrite project is reported to be at its free resource limit and contains the old AI Council staging database. It must not be used for MatchBrief.
- No domain has been purchased.
- The existing Appwrite static site may be repurposed only after a backup and rollback path are verified and the complete MatchBrief preview is ready.
- Cloudflare Workers are not used.

See [Free-tier quotas](docs/matchbrief/FREE_TIER_QUOTAS.md).

## Legacy AI Council code

The previous AI Council work is preserved in `web/`, `src/`, `worker/`, `migrations/`, `registry/`, `docs/` and related tests. It is not the current product and is not deployed by MatchBrief. Do not add MatchBrief tables to the AI Council database.

## Secrets

No secrets are committed. `.env.example` contains blanks only. The browser receives only a public Appwrite endpoint and project ID when a deployment is configured. Server-side API keys belong in the hosting environment, never in this repository or in `marketplace/js`.

## License

No license is granted for commercial use until the owner adds one. The pilot is for internal evaluation.
