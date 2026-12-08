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

## Configuration host allowlist

Two public URLs decide where the browser sends credentials: `neon.authUrl`
receives the user's email, password and session cookie, and `neon.dataApiUrl`
receives the session JWT. Both are therefore restricted to Neon-managed
hostnames, not merely to "a clean https URL".

Accepted shapes (both first-party suffixes are valid):

```text
https://ep-<id>.neonauth.<labels>.aws.neon.tech/<path>     (authUrl)   this project's staging
https://ep-<id>.apirest.<labels>.aws.neon.tech/<path>      (dataApiUrl)
https://ep-<id>.neonauth.<labels>.aws.neon.build/<path>    (authUrl)   official SDK derivation
https://ep-<id>.apirest.<labels>.aws.neon.build/<path>     (dataApiUrl)
https://ep-<id>.neonauth.neon.tech/<path>                  (authUrl)   bare service host
https://ep-<id>.apirest.neon.tech/<path>                   (dataApiUrl)
```

Enforced by `parseNeonPublicUrl()` and `validatePublicConfig()`:

- scheme must be `https`, with no username, password, query string or fragment;
- the host must end at `.neon.tech` or `.neon.build` (anchored first-party
  suffixes), so `ep-x.neonauth.attacker.example`,
  `ep-x.neonauth.neon.tech.attacker.example` and
  `ep-x.neonauth.aws.neon.build.attacker.example` are refused;
- every host label must be a valid DNS label;
- the first label must start with `ep-`, the second label must be exactly
  `neonauth` for the Auth URL and `apirest` for the Data API URL;
- both URLs must carry the same endpoint id **and the same remaining routing
  suffix** (`<labels>` above). The SDK derives both URLs from one base URL, so a
  differing suffix means two deployments were mixed;
- the Auth path must end at `/auth` and the Data API path at `/rest/v1`, with the
  same **non-empty** database segment in front of both (`/<database>/auth` and
  `/<database>/rest/v1`), which is the shape the official SDK derives and the
  shape the console prints. A root-only `/auth` with `/rest/v1` names no
  database and is refused;
- a non-default port is refused. The SDK can derive `:8443` for local split-port
  setups, but a public deployment serves both services on 443 and a custom port
  would be a configuration mistake here.

`validatePublicConfig()` and `isNeonConfigured()` both call one exported
predicate, `neonPublicConfigProblems()`, so the startup message and the internal
"is Neon usable" answer cannot drift apart. An earlier revision compared only
the endpoint id in `isNeonConfigured()`, which let a pair with different routing
suffixes be treated as configured; a regression test now asserts the two
functions agree on every fixture pair.

A rejected configuration raises a "Configuration blocked" state and
`createServices()` throws before any client is constructed, so no password, OTP
or JWT request is ever sent to the rejected host.

This parser supports the `ep-<id>.<neonauth|apirest>.<labels>` host form with a
database path only. A no-path form on other host labels is not accepted here; it
would need its own exact parser and its own tests rather than a relaxed rule.

Uncertainty: the official SDK exposes a `deriveUrls` option and an object form
so wrappers (for example a self-hosted proxy) can choose other hosts. That is a
library capability, not a statement that this app should trust an arbitrary
host with passwords and JWTs. No custom hostname is accepted today. If a proxy
is ever needed, it must be added as an explicit, separately tested allowlist
entry, never as "any https URL".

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

## Client query construction: two separate layers

`marketplace/js/neon-data.js` builds PostgREST query strings. Two different
layers are involved and conflating them is a real bug class:

1. **URL layer.** PostgREST splits the query string on `&` and `=` and only then
   percent-decodes each part. Encoding a value (`&` → `%26`, `=` → `%3D`,
   `+` → `%2B`) is what stops a value from adding a parameter.
2. **Query grammar layer.** After decoding, PostgREST parses the value as query
   grammar. The reserved characters are `,` `.` `:` `*` `(` `)`, and the official
   grammar says such values "have to be surrounded in percent encoded double
   quotes `%22` for correct processing".

The two layers need opposite treatment because the parsers differ:

| Position | PostgREST parser | Rule applied here |
| --- | --- | --- |
| scalar (`eq.`, `like.`, …) | `pSingleVal` = `many anyChar`: every character is literal | never quoted; quoting would add literal quote characters |
| `in.(...)` item | `pListVal`/`pListElement`: `,` and `)` are delimiters | quoted with `%22` when the item contains `,` `.` `:` `*` `(` `)` `"` `\` or is empty, with `\"` and `\\` escapes inside |

Concretely:

- `{ name: { in: ["Hebdon,John", "Williams,Mary"] } }` becomes
  `name=in.(%22Hebdon%2CJohn%22,%22Williams%2CMary%22)`, which decodes to the
  documented `name=in.("Hebdon,John","Williams,Mary")`.
- A quote or backslash inside an item uses the documented escapes, decoding to
  `in.("Quote:\"","Backslash:\\")`.
- `{ name: { eq: "Hebdon,John" } }` stays `name=eq.Hebdon,John`: no quotes,
  because `eq` takes the whole remainder literally.
- `like` and `ilike` keep `*` as the wildcard, so `like.*MS*` is emitted exactly
  as the documentation shows.
- `is` accepts only `null`, `true`, `false` and `unknown`.
- Deliberately unsupported, rejected with `INVALID_QUERY` before any request:
  `null` with an operator other than `is`, `null` inside an `in` list, an empty
  `in` list, object or array values in scalar position, and identifiers that
  contain reserved characters (this schema has none, so they fail closed rather
  than being quoted).
- `update` and `delete` refuse an empty or missing filter, so a missing filter
  object can never become a table-wide write.
- The raw `request()` helper is internal. The client exposes only the validated
  `rpc`, `select`, `insert`, `update` and `remove` methods.

Two character classes are deliberately treated differently, because quoting the
wrong one is as wrong as quoting none:

| Class | Characters | Treatment |
| --- | --- | --- |
| Grammar reserved | `,` `.` `:` `*` `(` `)` | quoted in `in.(...)` items; literal and unquoted in scalars |
| Quote and backslash | `"` `\` | escaped inside the quotes (`\"`, `\\`); percent-encoded in scalars |
| URL-significant only | `&` `=` `#` `+` `%`, space, non-ASCII | percent-encoded only, never quoted: they are not list delimiters, and the query string is split before decoding |

Version note: the parser definitions (`pSingleVal`, `pListVal`, `pListElement`,
`pQuotedValue`) are byte-identical in PostgREST v11.2.1 and v12.2.3, and the
reserved-character rule is documented in the v16 URL grammar. The behaviour
above is therefore stable across every version this project could target.

Value types: only `string`, finite `number`, `boolean` and `bigint` are emitted.
`NaN`, `Infinity`, functions, symbols, plain objects and arrays are rejected
before the request is built, because any fallback representation would silently
change what the filter means.

## Auth transport review (read-only)

Flow implemented in `marketplace/js/neon-auth.js`:

| Step | Request | Credentials | Token |
| --- | --- | --- | --- |
| sign-up | `POST /sign-up/email` | `include` | `set-auth-jwt` captured in memory when the response carries a session |
| OTP verification | `POST /email-otp/verify-email` | `include` | same, falling back to `GET /get-session` |
| sign-in | `POST /sign-in/email` | `include` | same; an opaque session token in the body fails the three-part JWT check, then `/get-session` supplies the JWT |
| session read | `GET /get-session` | `include` | `set-auth-jwt` → in-memory token; a 401 clears it |
| Data API | `POST /rpc/...` | `omit` | `Authorization: Bearer <jwt>` only |
| anonymous | `POST /token/anonymous` | `omit` | short-lived public JWT |
| sign-out | `POST /sign-out` | `include` | cleared in `finally`, even when the call fails |
| page reload | module state resets | `include` | `/get-session` rehydrates from the provider cookie |

Token lifetime and refresh: the JWT `exp` claim is read without verification and
used only to decide when to re-read the session. The token is reused until 30
seconds before expiry, then `getAccessToken()` calls `/get-session` again. There
is no refresh-token grant in this code: refresh is delegated to the provider
session cookie. If the session is gone, `getAccessToken()` returns null and the
store raises `AUTH_REQUIRED` without sending a request.

Cross-site reality: the page origin is `https://matchbrief-pilot.onrender.com`
and the Auth host is on `neonauth.c-10.eu-central-1.aws.neon.tech`. These are
different registrable domains, so the session cookie is third-party. For the
credentialed `/get-session` call to work, the provider must emit the cookie with
`SameSite=None; Secure`, answer with `Access-Control-Allow-Credentials: true`
and the exact origin, and list `set-auth-jwt` in `Access-Control-Expose-Headers`.
Without that last header `response.headers.get()` returns null and the client
silently falls back to `/get-session`. Better Auth documents that Safari ITP
blocks third-party cookies entirely, which would break rehydration after a
reload while leaving sign-in working.

Not verified: the emitted cookie flags, the expose-headers list, the CORS
credentials answer and third-party-cookie behaviour. See
[Verification status](#verification-status).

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
| Auth reachable but the Data API never contacted (guest `401`) | "Neon Auth reachable" banner; no claim that data is stored. |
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
  sending anything;
- `in.(...)` output is checked against a replica of PostgREST's own
  `pSingleVal`/`pListVal`/`pListElement`/`pQuotedValue` parsers, so the tests
  assert grammar, not only percent-encoding;
- unfiltered `update` and `delete` are rejected with zero requests sent;
- the raw `request()` helper is not reachable from the returned client;
- the auth client keeps the JWT in memory, refreshes through `/get-session` only
  near expiry, clears it on 401 and on sign-out, never persists it in
  `localStorage`/`sessionStorage`/`document.cookie`/the URL, and sends the Data
  API only a bearer token with `credentials: "omit"`.

**NOT YET VERIFIED** (no staging identity was created, by design):

- Auth session cookie attributes (`Secure`, `HttpOnly`, `SameSite`) on a real
  browser session against the staging Auth endpoint.
- Whether `set-auth-jwt` is listed in `Access-Control-Expose-Headers`, and
  whether the Auth endpoint answers credentialed requests with
  `Access-Control-Allow-Credentials: true` and the exact origin.
- Third-party-cookie survival across a page reload, and Safari ITP behaviour.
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
