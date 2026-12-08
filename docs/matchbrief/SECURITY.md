# Security model

## Scope and status

MatchBrief is a pilot. This document describes the controls implemented in the
repository and the controls that are still unverified. It is **not** a
certification, an independent audit report, a penetration-test result or a legal
opinion. Nothing here should be read as "production ready".

Three environments exist and must not be confused:

| # | Environment | What is deployed | Identity and storage | Status |
| --- | --- | --- | --- | --- |
| A | Publicly deployed demo | Render **static site** `srv-dcbvj1m8bjmc73ag8n3g` serving commit `52a44d1` from `product/global-demand-marketplace`, `autoDeploy` off | No backend configured, so `resolveMode()` falls back to **demo**: fictitious data in `localStorage` | Live, demo only, no real accounts |
| B | Configured Neon staging backend | Neon project with the `matchbrief` schema on child branch `matchbrief-staging` (`br-broad-dream-bhmo7ajm`), Managed Auth and Data API configured | Neon Managed Auth + RLS/RPCs | Provisioned, **not** reachable from the deployed preview, no end-to-end signup-to-live-DB test has passed |
| C | Future integrated build | This branch once deployed | Same as B | **Not deployed** |

Environment A is a browser demo. It stores passwords as a salted, single
SHA-256 digest in `localStorage`. That is a sandbox device to keep the demo
usable, **not** a password-hashing scheme, and it must never receive a real
password, a real customer contact or a real account. See
[The legacy demo sandbox](#the-legacy-demo-sandbox).

Environment B/C use provider-managed authentication. No password is hashed,
stored or compared by this repository's code.

## Identity and sessions (Neon Managed Auth / Better Auth)

Verified from the child-branch Auth configuration and the client adapter:

- Email and password sign-up/sign-in, with **required email OTP verification**
  before the account can use the app.
- `localhost` is disabled. Trusted origins are exactly
  `https://matchbrief-pilot.onrender.com`. No wildcard, no extra origin.
- The browser calls the hosted Neon Auth endpoint over HTTPS. The session JWT is
  kept **in memory** in `marketplace/js/neon-auth.js`; no token is written to
  `localStorage`, `sessionStorage`, a cookie set by our code, or a URL.
- A page reload therefore starts signed out until the Auth session is
  re-established from the provider-managed session.
- Password hashing is Better Auth's documented default (scrypt), executed by the
  Neon Auth service. It is **provider-managed**: this repository contains no
  hashing code, no pepper and no password material for staging accounts.
- The Data API receives the JWT as `Authorization: Bearer`. PostgreSQL derives
  `auth.user_id()` from that JWT; the browser never sends a user id that the
  database trusts.

Unverified (see [Verification status](#verification-status)): the concrete
`Secure` / `HttpOnly` / `SameSite` attributes of the Auth session cookie on a
real browser session.

## The legacy demo sandbox

`marketplace/js/store.js` is a `localStorage` repository used only when no
backend is configured.

- Passwords are salted and digested once with SHA-256 (`crypto.subtle.digest`).
- This is deliberately weak: no work factor, no server, no rate limit that a
  visitor cannot clear, and the "database" is the visitor's own browser.
- It exists so the marketing preview can demonstrate the workflow. It is **not**
  an authentication system, not a password store, and must never be used for
  real personal data, real accounts or real contact details.
- The UI states this in the demo banner and the environment status panel.

## Authorization boundary

The database, not the client, decides what a request may do.

- 13 tables in schema `matchbrief`, all with Row Level Security enabled and
  **default deny**.
- Every table has exactly one `SELECT` policy, scoped to `authenticated` and
  expressed in terms of `auth.user_id()` (owner or participant). There is no
  insert, update or delete policy: clients cannot write tables at all.
- Direct client write grants are revoked. `authenticated` holds `SELECT` on nine
  tables, column-level `SELECT` on `intro_requests`, and nothing on `audit_log`,
  `contact_messages` or `rate_limits`.
- `anon` holds no table privilege. Anonymous access is limited to three
  functions: the public directory, a public provider by slug, and the contact
  message form.
- All business writes go through narrow `SECURITY DEFINER` functions. Each one
  pins `search_path = matchbrief, pg_temp`, derives identity from
  `auth.user_id()` and re-checks ownership or role before writing.
- The migration contains no dynamic SQL built from user input. The only
  `EXECUTE` statements are two fixed `CREATE ROLE` strings.
- Admin functions call `require_admin()`, which reads `is_admin` from
  `matchbrief.profiles`. The self-service `upsert_profile(role, display_name)`
  function cannot set `is_admin` and rejects unknown roles.
- Consent-gated introductions: `approve_intro` checks that the caller owns the
  brief and that the intro is still `requested`; the share row is written by the
  function, and `intro_shares` is readable only by the buyer and the approved
  provider.

## Data API exposure

Verified from the child-branch Data API settings:

- Only the `matchbrief` schema is exposed.
- The anonymous role is `anon`; row cap `db_max_rows = 100`; extra search path
  `matchbrief`.
- OpenAPI is disabled; aggregates and `Server-Timing` are disabled; CORS allows
  only the Render origin.

## Contact privacy

The central privacy rule is unchanged:

> A provider never receives buyer contact details until the buyer explicitly approves that specific intro.

Implementation:

- Briefs and contacts are separate records (`buyer_requests`,
  `request_contacts`). `request_contacts` is owner-only.
- The public directory, matches and provider opportunities contain no contact
  fields, no buyer title and no buyer summary.
- `intro_shares` is server-written and readable only by the buyer and the
  approved provider.
- If `CONTACT_UNLOCK_ENABLED` is false, the unlock fails closed.

## Client query construction

`marketplace/js/neon-data.js` builds PostgREST query strings. PostgREST parses
those strings as a query grammar, and RPC arguments are JSON, so this is a
query-grammar tampering surface rather than a SQL injection path. The adapter
therefore:

- accepts only a closed operator allowlist (`eq`, `neq`, `gt`, `gte`, `lt`,
  `lte`, `like`, `ilike`, `is`, `in`);
- validates table, function, column and order identifiers against
  `^[a-z][a-z0-9_]{0,62}$`;
- bounds `limit` to 1–1000;
- percent-encodes values to the RFC 3986 unreserved set, so `&`, `=`, `#`, `,`,
  `(`, `)` and `*` inside a value can never become grammar;
- rejects the request before it is sent, with `INVALID_QUERY`, and maps that to a
  safe application error.

## Input validation and abuse controls

- Runtime validators for briefs, contacts, provider profiles, abuse reports and
  contact messages.
- Control characters are stripped; text is trimmed and length-limited.
- URLs must be HTTPS; emails are normalized and checked.
- Honeypot fields block obvious bots; link floods and repetitive text are
  flagged.
- Duplicate briefs inside a ten-minute window are rejected.
- Server-side rate limits in `matchbrief.rate_limits` (5 briefs/hour, 10 intro
  requests/day, 3 abuse reports/hour, 3 contact messages/hour). Client-side
  limits are a UX convenience only.

## Data minimisation

MatchBrief does not ask for passwords or API keys for other systems, customer
files, identity documents, payment card data, endpoint telemetry or model
prompts. The forms warn users not to submit secrets.

## Audit

- Account, brief, intro, verification, moderation and export actions append to
  `matchbrief.audit_log`.
- `audit_log` has no client read or write permission; it is written only by
  `SECURITY DEFINER` functions.
- Audit rows do not contain buyer contact details.
- Retention and an external immutable sink remain future work.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| No backend configured | Labelled demo sandbox only; no remote writes. |
| Backend configured but unreachable | "Backend unavailable" banner; no demo fallback; no write. |
| Public config incomplete, mixed or credential-bearing | "Configuration blocked"; the page stops before connecting. |
| Invalid or expired session | Protected pages redirect to sign-in; calls fail with `AUTH_REQUIRED`. |
| Email not verified | Sign-up stops at the OTP step; no profile write. |
| Contact unlock disabled | No contact share; no reveal. |
| Provider pending/suspended | Excluded from the directory and from matching. |
| Rate limit exceeded | 429-style application error; no write. |
| Missing buyer approval | Provider view stays locked. |

## Verification status

Verified in this repository, by automated tests that run against the real
migration in PGlite:

- every `SECURITY DEFINER` function pins `search_path = matchbrief, pg_temp`;
- the migration has no dynamic SQL and only two fixed `EXECUTE` statements;
- function and table grants match the allowlists above;
- `anon` cannot read buyer/contact rows or call protected write functions;
- `authenticated` cannot insert, update or delete tables;
- owner/participant `SELECT` policies isolate buyers, providers and intro
  shares;
- `upsert_profile` cannot set `is_admin` or accept an unknown role;
- hostile strings passed as JSON RPC arguments are stored or ignored as literal
  data and cannot change the schema;
- uuid-typed arguments reject non-uuid text;
- the client adapter rejects hostile operators, identifiers and values before
  sending anything.

**NOT YET VERIFIED** (no staging identity was created, by design):

- Auth session cookie attributes (`Secure`, `HttpOnly`, `SameSite`) on a real
  browser session against the staging Auth endpoint.
- JWT → `auth.user_id()` mapping and RLS enforcement through the live Data API
  (as opposed to the PGlite harness, which simulates the claim switch).
- Live CORS behaviour and trusted-origin rejection for a disallowed origin.
- Deploy-time HTTP security headers for the integrated build.

The manual procedure for each is in
[NEON_STAGING.md](NEON_STAGING.md#manual-staging-verification-owner-only-after-a-preview-deploy).

## Hosting and performance notes

These affect availability, not authorization, and are recorded so no one adds a
workaround for a problem that does not exist:

- The Render service is a **static site**, served from a global CDN. Static sites
  do not spin down. The 15-minute idle shutdown and ~1-minute cold start apply to
  Render **Free web services** only. Do not add a keep-warm monitor
  (UptimeRobot or similar) for this site.
- Neon **database compute** is separate: it auto-suspends after 5 minutes idle
  and resumes in a few hundred milliseconds. That is expected and needs no
  mitigation.
- Neon Free published limits (current docs): 1 GB Postgres storage per project,
  100 CU-hours per project per month, 5 GB public egress per project per month,
  10 branches per project. Remaining plan quota is not claimed here.

## Known limitations

- No independent penetration test, SOC 2, ISO 27001 or similar certification is
  claimed.
- No production database, deployment or paid resource exists for this work.
- No payment processing is enabled.
- Email delivery depends on Neon's shared sender during the pilot.
- The demo sandbox is not a secure identity system and must not hold real data.

## Reporting a vulnerability

Use the contact page with the topic "Security". Do not access other users' data,
disrupt the service, or publish details before the operator has had a reasonable
chance to respond.
