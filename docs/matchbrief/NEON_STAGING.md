# Neon staging runbook

Status: **MatchBrief child branch provisioned on Neon; PR #61 is not deployed.**

This document describes the Neon path for MatchBrief. It does not authorise a
production launch, a paid resource, a billing change or a destructive database
operation.

## Branch identity (verified 2026-12-08)

| Item | Value |
| --- | --- |
| Neon project | `aivendormap-cloud` (`curly-mode-97320160`) |
| Database | `aivendormap` |
| MatchBrief staging branch | `matchbrief-staging` (`br-broad-dream-bhmo7ajm`) |
| MatchBrief staging endpoint | `ep-lucky-shape-bhptx11e` |
| Endpoint state | `active`; min and max compute each `0.25` CU |
| Created from (legacy AIVendorMap parent/default, not the MatchBrief target) | `br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol` |
| Business schema | `matchbrief` (isolated from `neon_auth` and `public`) |
| Static preview | `https://matchbrief-pilot.onrender.com` |

MatchBrief staging is **only** the child branch `matchbrief-staging`
(`br-broad-dream-bhmo7ajm`) with endpoint `ep-lucky-shape-bhptx11e`. This is the
staging target for the migration, Auth, the Data API and all MatchBrief writes.

The branch was created from the legacy AIVendorMap parent/default branch
`br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol`. That legacy branch is not
the MatchBrief staging target: it keeps its existing AIVendorMap data and must
not receive the `matchbrief` migration, MatchBrief Auth/Data API traffic or
MatchBrief rows.

MatchBrief row access on the child branch is restricted by RLS, grants and the
`SECURITY DEFINER` RPCs described below, not by the branch name.

## Remote state versus this repository

Read-only Neon control-plane checks on 2026-12-08 show that the child branch
already has the `matchbrief` schema (13 base tables) next to the 9 `neon_auth`
tables, Neon Auth enabled, and the Data API enabled with only `matchbrief`
exposed.

The static Render preview at `https://matchbrief-pilot.onrender.com` still
serves the **parent** commit `52a44d1`. PR #61 is **not** deployed and this
branch does not deploy it. Treat the remote staging configuration as separate
from the repository: the values below were observed, not changed here. The owner
also tightened `db_extra_search_path` to `matchbrief` and readback confirmed the
remaining Data API settings.

This branch does **not** change the remote Neon configuration, the trusted
origins, the Data API settings or any database row. It documents what exists so
the next owner action is unambiguous.

## Neon Auth on the child branch

Neon Auth (Better Auth) is enabled on `br-broad-dream-bhmo7ajm`.

| Setting | Verified value |
| --- | --- |
| Public auth URL | `https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth` |
| JWKS URL | `https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth/.well-known/jwks.json` |
| Email/password signup | enabled, with required OTP email verification |
| Localhost origin | `false` |
| Trusted origins | exactly `https://matchbrief-pilot.onrender.com` |
| Organization plugin | disabled |
| Email delivery | Neon shared sender |

These are public values, not secrets. Never substitute a database connection
string for either URL.

## Neon Data API on the child branch

| Setting | Verified value |
| --- | --- |
| Public Data API URL | `https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1` |
| Exposed schemas (`db_schemas`) | `[matchbrief]` |
| Anonymous role | `anon` |
| Max rows | `100` |
| OpenAPI mode | disabled |
| CORS allowed origin | exactly `https://matchbrief-pilot.onrender.com` |
| JWT role claim key | `.role` |
| Aggregates | disabled |
| Server timing | off |
| `db_extra_search_path` | `matchbrief` (tightened; readback confirmed) |

The schema metadata endpoint also lists the built-in `auth`, `neon_auth` and
`public` schemas. That listing is not exposure: the configured `db_schemas`
value is only `matchbrief`. Do not add `neon_auth`, `auth` or `public` to
`db_schemas`.

## Verification note (read-only checks, 2026-12-08)

These checks were performed read-only against the child branch. No row content
was read, exported or exposed, and no write was performed.

- Schema separation: 13 MatchBrief base tables live in `matchbrief`; 9
  `neon_auth` tables remain in `neon_auth`. No MatchBrief table is in `public`.
- RLS: enabled on all 13 MatchBrief tables. Only `SELECT` policies exist, for
  owner or participant rows.
- `anon`: cannot `SELECT` `buyer_requests` and cannot execute
  `create_buyer_request`.
- `authenticated`: can execute `create_buyer_request`, but has no direct
  `INSERT` privilege on `buyer_requests`.
- Contact tables: no direct write grants for client roles.
- Functions: every `SECURITY DEFINER` function pins
  `search_path = matchbrief, pg_temp`.
- Required functions present: `auth.user_id()`, `create_buyer_request`,
  `provider_opportunities_feed`, `approve_intro`, `delete_my_data`,
  `admin_contact_messages`, `admin_resolve_contact_message`.
- Anonymisation: `generate_matches` no longer copies `projectTitle` or
  `projectSummary` into provider-readable data.
- Deletion: `delete_my_data` removes the `profiles` row.
- Row-count metadata only: `profiles` 1, `buyer_requests` 1,
  `request_contacts` 1, `audit_log` 1.

The row counts are metadata only. Do not inspect, export or publish the row
contents, and do not assume those rows are synthetic. Treat them as real pilot
data.

Free usage was still within the project quota at the last check. Do not claim
that the quota renews on an hourly timer; renewal timing was not verified.

## Data API hardening applied (readback confirmed)

The owner tightened `db_extra_search_path` from `matchbrief, public` to
`matchbrief` only. The repository migration does not need `public`:

- No function body references a `public.`-qualified object.
- Every function pins `search_path = matchbrief, pg_temp`.
- Identity is `auth.user_id()` (schema-qualified) and `gen_random_uuid()` is in
  `pg_catalog` on the Neon PostgreSQL version, so neither needs `public`.

Readback after the change confirms:

| Setting | Verified value |
| --- | --- |
| `db_extra_search_path` | `matchbrief` |
| `db_anon_role` | `anon` |
| `db_max_rows` | `100` |
| `db_schemas` | `[matchbrief]` |
| OpenAPI mode | disabled |
| CORS allowed origin | exactly `https://matchbrief-pilot.onrender.com` |
| Aggregates | disabled |
| Server timing | off |

This repository did not change the remote setting. If a future function needs a
`public` object, schema-qualify it instead of widening the search path.

## What the migration creates

`marketplace/neon/migrations/0001_matchbrief_schema.sql` is idempotent. It
creates:

- `matchbrief.profiles`, `providers`, `buyer_requests`, `request_contacts`,
  `matches`, `provider_opportunities`, `intro_requests`, `intro_shares`,
  `memberships`, `abuse_reports`, `contact_messages`, `audit_log` and
  `rate_limits`.
- Server-side matching, provider feed, intro approval, admin, export and
  deletion RPCs.
- Default-deny RLS policies and explicit grants.
- `auth.user_id()` as the only identity source. Browser-supplied user IDs are
  ignored.
- Rate limits and audit events written inside the database.
- A provider brief built only from structured fields. The buyer-written
  `projectTitle` and `projectSummary` are never copied into provider-readable
  data; a check constraint rejects them if a future function tries.
- Self-service deletion that removes the `profiles` row, owned contacts, shares
  and other user-linked rows, then writes one non-identifying deletion audit
  event with null actor and target ids.

It does not drop, truncate or alter `neon_auth`. It does not create a role,
extension or secret.

## Apply the migration to the child branch (owner-only)

Use a server-side connection string copied from the MatchBrief staging child
branch (`br-broad-dream-bhmo7ajm`, endpoint `ep-lucky-shape-bhptx11e`). Never use
the legacy parent `br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol`, and never
put this value in browser code, the repository or a static site environment
variable. Use a direct (non-pooled) connection for DDL.

```sh
export MATCHBRIEF_STAGING_DATABASE_URL="postgresql://..."
psql "$MATCHBRIEF_STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f marketplace/neon/migrations/0001_matchbrief_schema.sql
```

Before running it, confirm the connection targets the child branch endpoint.
After running it, confirm the `matchbrief` schema exists and `neon_auth` is
unchanged.

The migration is safe to run more than once. Re-running it updates functions,
policies and grants but does not delete business rows.

Rollback is deliberately not automated. If the schema must be removed, the
owner must take a backup and run a reviewed destructive statement in the Neon
console. This branch does not run that statement.

## Support inbox and privacy requests

Contact-form submissions are stored in `matchbrief.contact_messages`. The
migration adds `sender_user_id` (set only when the request carries an
authenticated user JWT, never for an anonymous token), `resolved_at` and
`resolved_by`. Signed-in senders can export their own messages through
`export_my_data()` and remove them through `delete_my_data()`.

Admins read and update the inbox only through two `SECURITY DEFINER` RPCs:

- `matchbrief.admin_contact_messages()` returns the latest messages.
- `matchbrief.admin_resolve_contact_message(p_message_id uuid, p_status text)`
  sets `new`, `reviewing` or `resolved`, and records the resolving admin.

Both RPCs call `matchbrief.require_admin()`. Client roles receive no direct
`select`, `insert`, `update` or `delete` grant on `contact_messages`; default
deny and RLS remain in force. The moderation summary RPC deliberately excludes
contact details; the support inbox is a separate tab in `admin.html`.

## Public browser configuration

The browser only receives public URLs and the non-secret payment flag. Copy
`marketplace/neon/runtime-config.example.js` to `marketplace/runtime-config.js`
and load it before the module scripts, or inject the same object at build time.

```js
window.MATCHBRIEF_CONFIG = {
  mode: "neon",
  neon: {
    authUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    dataApiUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
  },
  flags: { PAYMENT_ENABLED: false, CONTACT_UNLOCK_ENABLED: true },
};
```

Both URLs must come from the MatchBrief staging child branch
(`br-broad-dream-bhmo7ajm`, endpoint `ep-lucky-shape-bhptx11e`). Copy the exact
`https://...apirest.../<database>/rest/v1` URL shown in the Data API settings.
Do not guess it and do not substitute a database connection string.

The live `marketplace/runtime-config.js` holds only these public values,
`PAYMENT_ENABLED: false` and no secret. Keep live configuration separate from
any local override; do not create a `runtime-config.js` that embeds secrets or a
private database URL.

`DATABASE_URL`, `MATCHBRIEF_STAGING_DATABASE_URL`, `NEON_API_KEY`,
`PGPASSWORD` and any service-role token are server-only. They must never appear
in `marketplace/`, `runtime-config.js`, a Render static environment variable or
any `VITE_*`/public variable.

## Official SDK note

The current official package is `@neon/neon-js` (use the exact pinned
`0.10.2`, or a tested newer exact version). The older `@neondatabase/neon-js`
and `@neondatabase/auth` packages are deprecated and must not be added.

`@neon/neon-js` requires Node >=20.19 (CI uses Node 22/24) and a bundler. This
static site has no bundler, so `marketplace/js/neon-data.js` implements the
documented PostgREST RPC contract in dependency-free ESM instead of leaving a
bare npm import the browser cannot resolve. Browser modules do not import
`@neon/*` or `@neondatabase/*`.

If the adapter is later replaced with the official SDK, add a build step that
bundles `createClient({ auth: { url }, dataApi: { url } })` from
`@neon/neon-js@0.10.2` into a local `marketplace/vendor/` module, commit or
build that output, and run the same tests. Do not change the publish path to a
source tree that contains bare package imports.

## Trusted origin

The child branch already lists exactly one trusted origin:

```
https://matchbrief-pilot.onrender.com
```

Localhost is disabled (`false`). No origin change is needed for the pilot
preview.

If local browser testing is required later, the owner may add the exact
localhost origin used by the local static server (for example
`http://localhost:8000`). Do not use a wildcard. Do not use
`https://*.onrender.com`. Do not use `http://` for the Render preview.

Do not add `https://aivendormap-preview.onrender.com` to this branch. That old
preview belongs to the legacy AIVendorMap parent and is not served by the
MatchBrief staging branch.

If the Neon Data API enforces an allowed-origin list, it must contain the same
exact origin. It currently contains exactly
`https://matchbrief-pilot.onrender.com`. The static site CSP already allows
`https://*.neon.tech` in `connect-src`; it does not allow arbitrary origins.

This branch does **not** change the remote Neon configuration. Staging-branch
Auth/Data API verification and any origin update are owner actions performed
after CI is green and the preview URL is confirmed.

## Hosting: Render static site, no keep-warm

Verified from the Render control plane on 2026-12-08: the service
`srv-dcbvj1m8bjmc73ag8n3g` is a **static site**, not a Free web service.

- Static sites are served from a global CDN and do **not** spin down.
- The 15-minute idle shutdown and ~1-minute cold start that people quote for
  Render apply to **Free web services** only. They do not apply here.
- Do **not** add UptimeRobot or any other keep-warm monitor. It would add
  third-party traffic and a false sense of reliability for a problem the static
  site does not have.
- Neon **database compute** is a separate mechanism: it auto-suspends after
  5 minutes idle and resumes in a few hundred milliseconds. That is expected,
  and the app already fails closed with a clear banner if a request arrives
  during the resume.

Deployment facts:

- Publish path: `marketplace`
- Preview URL: `https://matchbrief-pilot.onrender.com`
- Branch: `product/global-demand-marketplace` (the parent feature branch)
- Auto-deploy: **off**. Trigger the preview manually after the PR is integrated.
- Build command: `npm run marketplace:check && npm run marketplace:test`.
  The test runner installs the locked dev dependency once when
  `@electric-sql/pglite` is missing, so no separate install step is required.
- Do **not** create a second Render service. Do not repoint or disrupt the old
  `aivendormap-preview` service attached to the AIVendorMap branch.

Because auto-deploy is off and the service still builds the parent branch, the
preview serves parent commit `52a44d16ea884a06f3a407e077193130ada3dfe2`.
PR #61 and this branch are not deployed. Do not change the Render service branch
from this task; the owner decides when to build the integrated branch.

The preview is a pilot staging surface, not production. The site is labelled
**Pilot preview** and, when no backend is configured, **Demo data**. It does not
claim production status.

## Neon Free usage measured on the child branch

Read-only metadata on 2026-12-08 for `br-broad-dream-bhmo7ajm`:

| Metric | Measured | Neon Free published limit |
| --- | --- | --- |
| `logical_size` | 33,267,712 bytes (~31.7 MiB) | 1 GB Postgres storage per project |
| `data_transfer_bytes` | 819,514 bytes (~0.78 MiB) | 5 GB public egress per project per month |
| Compute | auto-suspend after 5 min idle, resume in a few hundred ms | 100 CU-hours per project per month |
| Branches | child branch in use | 10 branches per project |

These are current published limits and a point-in-time measurement. Do **not**
state a remaining monthly quota or an account plan here: the control-plane usage
shown above is not enough to compute it, and an invented number is worse than no
number.

## Three environments, three different truths

| Environment | What a visitor gets | What must not be claimed |
| --- | --- | --- |
| (a) Deployed preview today, commit `52a44d1` | Demo sandbox: fictitious data in `localStorage`, no backend | That accounts are real, or that data is stored in Neon |
| (b) Neon staging backend on `matchbrief-staging` | Provisioned schema, Auth and Data API; reachable only from the trusted origin | That the deployed preview uses it, or that an end-to-end live signup test has passed |
| (c) Integrated build of this branch | Not deployed yet | Anything about production readiness or a launch |

See [SECURITY.md](SECURITY.md) for the security consequences of each.

## Smoke test after a preview deploy

Use fictitious accounts only. Do not use real buyer contact data.

1. Open the preview and confirm the Pilot preview banner is visible.
2. Create a buyer account, receive the OTP from Neon's shared sender, verify it,
   and sign in.
3. Submit a brief. Confirm matches are persisted and visible after a reload.
4. Create and verify a provider account. Submit a provider profile.
5. As an admin with the database-owned admin flag, verify the provider.
6. Confirm the provider feed shows an anonymised brief with no company name,
   website, notes or contact details.
7. Express interest. Confirm the buyer sees the intro request.
8. Approve the intro. Confirm only that provider can now see the contact record.
9. Confirm a second provider cannot open the same opportunity or intro.
10. Confirm the contact form and brief submission rate limits reject a flood.
11. Confirm no payment, checkout, card or billing network request is made.

## Client integration: startup validation and status banner

The browser modules validate the public configuration before any request is
made. `marketplace/js/config.js` rejects:

- a `MATCHBRIEF_MODE` other than `auto`, `demo`, `neon` or `appwrite`;
- any key whose name looks like a credential (`apiKey`, `serviceKey`,
  `databaseUrl`, `password`, `token`, `connectionString`, `pgpassword`,
  `privateKey`, `credential`) or any value shaped like a `postgres://` URL, a
  private key block or a `service_role` string. Only the key path is reported,
  never the value;
- a missing `NEON_AUTH_URL` or `NEON_DATA_API_URL` when Neon is selected or any
  Neon URL is present;
- a Neon URL that is not a clean `https` URL, or that carries credentials, a
  query string or a fragment;
- two Neon URLs from different endpoints (for example the staging child branch
  `ep-lucky-shape-bhptx11e` mixed with the legacy parent
  `ep-winter-pond-bhi21lol`);
- `PAYMENT_ENABLED` set to anything other than `false`.

Startup resolves to exactly one environment state, and the header banner states
it:

| State | When | Banner |
| --- | --- | --- |
| `demo` | No backend configured and the demo sandbox is enabled | **Demo data** — fictitious providers, nothing saved remotely |
| `auth-only` | Neon Auth answered, but the Data API has not been contacted yet (a guest's `401` proves only that Auth is reachable) | **Neon Auth reachable** — database access is verified when you sign in or perform a permitted action |
| `live` | Neon or legacy backend configured and a Data API call answered (signed-in `current_profile`, or a public read) | **Neon connected** — accounts and briefs stored in the database |
| `unreachable` | A backend is configured but the session call failed with a real error | **Backend unavailable** — nothing saved, demo data not shown |
| `misconfigured` | Validation failed | **Configuration blocked** — the page stops before connecting |

`misconfigured` and `unreachable` never fall back to demo data. The page renders
the blocking panel and stops instead of continuing with a null store, so a
visitor is never told a database is connected when it is not.

`auth-only` exists because a guest has no session: `/get-session` answers `401`,
which is normal and is not an outage, and the store returns before touching the
Data API. Reporting `live` at that moment would claim that briefs are "stored in
the database" when the database was never contacted. The banner is computed at
boot from `store.hasDatabaseContact()`, which only becomes true after a Data API
response; a successful public directory load does not upgrade the banner until
the next navigation.

`npm run marketplace:check` also runs
`scripts/check-marketplace-public-config.mjs`. It fails the build if a
credential shape or an unexpected key appears in `marketplace/runtime-config.js`,
`marketplace/neon/runtime-config.example.js` or any browser module. It reports
the file and the rule only and never prints a matched value.

## Client verification without a live database

`marketplace/tests/neon-e2e.test.js` drives the real browser modules
(`neon-auth.js`, `neon-data.js`, `neon-store.js`) against the real migration in
PGlite through a PostgREST-compatible `/rpc` shim. The stub Auth surface follows
the documented Better Auth routes and issues short-lived JWTs. The suite covers:

- anonymous directory read through the anonymous token, and rejection of
  anonymous buyer reads;
- sign-up with required email verification, a wrong OTP, a correct OTP, and the
  profile write that follows verification only;
- buyer brief creation with a browser-supplied `buyerUserId` that never reaches
  the RPC body;
- owned request visibility, and a second buyer seeing nothing;
- provider opportunity listing that contains no title, company, website, notes
  or contact data;
- interest, buyer approval, contact release only to that provider, and a second
  provider receiving `FORBIDDEN`;
- duplicate-brief and cross-buyer approval errors;
- a provider submission that tries to set its own owner id or verification
  status: the extra fields never reach the RPC and the profile stays `pending`
  and absent from the public directory.

`marketplace/tests/client-config.test.js` covers the startup validation, the
four environment states, the public-config guard and the match summary line.

## Manual staging verification (owner only, after a preview deploy)

These steps are not performed by this branch. They require the owner to deploy
the integrated branch and to use fictitious accounts only.

1. Open the preview and confirm the **Pilot preview** banner and the
   **Neon connected** banner. A **Backend unavailable** banner means the browser
   cannot reach Auth or the Data API; stop and check the trusted origin.
2. In the browser devtools Network tab, confirm the Auth requests go to
   `https://ep-lucky-shape-bhptx11e.neonauth...` and the Data API requests go to
   `https://ep-lucky-shape-bhptx11e.apirest.../rest/v1` with an
   `Authorization: Bearer` header that is a short-lived JWT.
3. Confirm no request contains a database URL, a Neon API key, a service-role
   key or a password, and that no payment or checkout request is made.
4. Create a buyer account with a fictitious address, receive the OTP from
   Neon's shared sender, verify it and sign in.
5. Submit a brief. Confirm the matches render and that the result summary shows
   a numeric eligible count, not `undefined`.
6. Reload the dashboard and confirm the brief and its matches are still listed.
7. Sign out, then request the dashboard URL directly and confirm the redirect to
   sign-in.
8. Create and verify a provider account, submit a provider profile, and confirm
   it stays private until an admin verifies it.
9. Confirm the provider feed shows the structured brief only: no title,
   summary, company name, website, notes or contact details.
10. Express interest, approve the intro as the buyer, and confirm only that
    provider sees the contact record. A second provider must see nothing.
11. Confirm the contact form and brief submission rate limits reject a flood.
12. Clear browser storage and confirm a signed-out visitor sees the public
    directory but no buyer data.

13. Session cookie attributes — **NOT YET VERIFIED**. With a signed-in
    fictitious account, open devtools → Application → Cookies for the
    `neonauth` origin and record `Secure`, `HttpOnly` and `SameSite`. Expect
    `Secure` and `HttpOnly`; cross-site requests need `SameSite=None`. Also
    confirm no JWT or password appears in `localStorage`, `sessionStorage` or
    the URL. Record the observed values; do not describe them as verified until
    they are observed.
16. Cross-origin auth transport — **NOT YET VERIFIED**. In the Network panel,
    open the `/get-session` response headers and record whether it carries
    `Access-Control-Expose-Headers: set-auth-jwt` and
    `Access-Control-Allow-Credentials: true`, and whether the request shows a
    session cookie being sent. Without the expose header the client falls back
    to a second `/get-session` round trip, so an extra request is a signal, not
    a failure.
17. Reload and third-party-cookie behaviour — **NOT YET VERIFIED**. After
    sign-in, reload the page and confirm the session is rehydrated from the
    provider cookie. Repeat in Safari (ITP) and in a browser profile with
    third-party cookies blocked. Record the result per browser; do not claim
    cross-browser persistence before observing it.
14. Trusted-origin rejection — **NOT YET VERIFIED**. From a different origin
    (for example a local static server, without enabling localhost in Neon),
    confirm the Auth request is rejected by CORS. Do not add that origin to the
    allowlist to make the test pass.
15. Response headers — **NOT YET VERIFIED**. Record the deploy-time
    `Content-Security-Policy`, `Strict-Transport-Security`,
    `X-Content-Type-Options` and `Referrer-Policy` for the integrated build. Do
    not claim header hardening before it is observed.

Record the exact commit tested, the preview URL and the date. Do not create real
buyer or provider accounts, and do not inspect or export existing staging rows.

## Failure behaviour

- If Neon is configured but unavailable, the UI shows a backend-unavailable
  error. It does not write to local storage and does not show demo data.
- If the auth token is missing or expired, protected calls fail with
  `AUTH_REQUIRED`.
- If RLS or an RPC rejects the action, the UI shows the database error code and
  message. It does not retry with elevated privileges.
- The demo sandbox is available only when `mode` resolves to `demo`, which
  happens only when no Neon or Appwrite backend is configured.

## What is not done here

- No remote Neon setting was changed by this repository: not Auth, not the Data
  API, not compute, not a branch. The owner separately tightened
  `db_extra_search_path` to `matchbrief` and restored the Data API settings
  listed above; readback confirmed them.
- No Render service was created, repointed or restarted; the preview still
  serves parent commit `52a44d1` and PR #61 is not deployed.
- No database row was read, written or migrated by this task.
- No branch was merged.
- No Appwrite resource was created or modified.
- No payment method, paid tier, paid AI provider or billing setting was enabled.
- No Cloudflare change was made.
- No production data was written.
