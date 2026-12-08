# Testing

## Commands

```sh
npm test
npm run marketplace:test
npm run marketplace:check
npm run marketplace:build:functions
```

`npm run marketplace:test` runs the Node test runner over `marketplace/tests/*.test.js`. `npm run marketplace:check` syntax-checks every JavaScript file under `marketplace/js` and runs the public-config guard (`scripts/check-marketplace-public-config.mjs`), which rejects credential shapes in the public bundle. `npm run marketplace:build:functions` copies the pure matching/validation core into the protected function and syntax-checks the function source.

## Coverage map

| Area | Test file |
| --- | --- |
| Deterministic scoring, gates, explanations, tie-break, public projection | `matching.test.js` |
| Brief/contact/provider/abuse/message validation, rate limiter, spam, duplicates | `validation.test.js` |
| Demo auth, request creation, ownership, intro approval, admin, payments, deletion | `store.test.js` |
| Permission strings, contact stripping, ownership, fail-closed flags | `permissions.test.js` |
| Appwrite client headers, queries, permissions, errors, fail-closed store | `appwrite.test.js` |
| Honeypot, duplicate, spam, rate limits, double-interest, suspension | `abuse.test.js` |
| Separate database, collection IDs, permissions, contact fields, seed enums, provisioning plan | `schema.test.js` |
| Page metadata, OG, JSON-LD, responsive breakpoints, accessibility, legal text | `ui.test.js` |
| Secret scan, API key absence, no AI/billing calls, no unsafe DOM | `security.test.js` |
| Protected function actions, server flags, consent, admin checks, audit | `functions.test.js` |
| Documentation and Arabic coverage | `docs.test.js` |
| Neon client modules against the real RPCs in PGlite (anonymous access, signup/OTP, buyer brief, provider feed, intro approval, cross-user denial) | `neon-e2e.test.js` |
| Neon auth/data adapters and error mapping | `neon-auth.test.js`, `neon-data.test.js`, `neon-store.test.js` |
| Migration, RLS, grants and RPC contracts in PGlite | `neon-schema.test.js` |
| Startup config validation, environment states, public-config guard, Neon host allowlist (arbitrary hosts, lookalike suffixes, swapped services, cross-endpoint ids, bad schemes), no-request proof, match summary | `client-config.test.js` |
| `search_path`, grants, RLS policies, hostile RPC arguments, admin escalation, direct table writes | `neon-security.test.js` |
| Operator/identifier/value allowlists, PostgREST quoting (`in.(%22…)`, `\"`/`\\` escapes), exact emitted URLs per reserved character, scalar literal semantics, type and non-finite rejection, fail-closed filter values | `neon-query-guard.test.js` |
| Auth transport: JWT capture from `set-auth-jwt`, in-memory storage, refresh near expiry, 401/sign-out clearing, bearer-only Data API calls | `neon-auth-transport.test.js` |

## What the tests deliberately do not do

- They do not call a live Appwrite project.
- They do not call Neon, Neon Auth or the staging Data API.
- They do not create real buyer or provider accounts, and they do not inspect or export existing staging rows.
- They do not create a database, collection, function or site.
- They do not call a payment provider.
- They do not send real email.
- They do not use a browser automation dependency by default.
- They do not test production data.

## Manual viewport check

The CSS includes breakpoints for 1440, 1024, 900, 768, 480 and 360 widths, with a 320px minimum. Before a staged deployment, open the landing page, wizard, directory, profile, dashboards and pricing page at:

- 320 × 568
- 360 × 640
- 768 × 1024
- 1024 × 768
- 1440 × 900

Check that:

- the header collapses without horizontal scrolling
- the wizard step rail remains usable
- filters wrap
- tables do not force the page wider than the viewport
- buttons remain at least 44px tall
- focus rings are visible

## Keyboard check

1. Tab from the top of each page.
2. Confirm the skip link appears first.
3. Confirm the mobile menu opens and closes with Enter/Space/Escape.
4. Confirm the wizard can move forward and back without a mouse.
5. Confirm the match cards and intro dialogs can be reached and dismissed.
6. Confirm the modal traps focus and returns focus to the trigger.
7. Confirm form errors are announced through the alert region.

## Privacy check

1. Submit a brief as a buyer.
2. Inspect the provider opportunity payload: it must not contain `contactEmail`, `contactPhone`, `contactName` or `buyerUserId`.
3. Express interest.
4. Confirm the provider still cannot see contact details.
5. Approve the intro.
6. Confirm the provider sees only the approved contact record.
7. Confirm the audit log does not contain the contact email.
8. Confirm a second provider cannot read the first provider's opportunity or share.

## CI

The marketplace workflow runs on pushes and pull requests touching `marketplace/`, `scripts/`, `docs/matchbrief/`, `README.md` or `.env.example`. It runs the tests, the syntax check and the function build. It does not deploy and does not need secrets.

See `.github/workflows/marketplace.yml`.
