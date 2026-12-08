# Neon staging runbook

Status: **staging configuration prepared, remote Neon settings not changed.**

This document describes the Neon path for MatchBrief. It does not authorise a
production launch, a paid resource, a billing change or a destructive database
operation.

## Staging resources

| Item | Value |
| --- | --- |
| Neon project | `aivendormap-cloud` (`curly-mode-97320160`) |
| Parent/default branch | `br-rapid-cell-bhjsgto7` (old AIVendorMap branch) — **do not use for MatchBrief migration or Data API** |
| MatchBrief staging branch | `matchbrief-staging` (`br-broad-dream-bhmo7ajm`), child of `br-rapid-cell-bhjsgto7` |
| Database | `aivendormap` |
| Business schema | `matchbrief` (created by the migration, isolated from `neon_auth`) |
| Neon Auth on child branch | **Not provisioned yet** |
| Data API on child branch | **Not enabled yet** |
| Compute on child branch | **Not created yet** |
| Static preview | `https://matchbrief-pilot.onrender.com` |

The default branch Auth URL
`https://ep-winter-pond-bhi21lol.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth`
and its JWKS URL are reference values for the old branch only. Do not use them
for `matchbrief-staging`, and do not run the MatchBrief migration or enable the
Data API on the default branch.

The child branch is the only branch this pilot may write to. It starts with no
MatchBrief business schema and no Auth/Data API provisioned.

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

## Provision Better Auth + Data API on the child branch (owner-only)

Do not perform these steps until CI is green and the owner approves. Do not
perform them on the default branch. No step in this repository has changed the
remote Neon configuration.

1. Open the Neon Console for project `aivendormap-cloud` and select **Branches**.
   Confirm the selected branch is `matchbrief-staging`
   (`br-broad-dream-bhmo7ajm`), not `br-rapid-cell-bhjsgto7`.
2. Add a compute endpoint to the child branch. Use the Free plan only. Do not
   add a paid compute size, read replica or paid add-on. Wait for the branch to
   become active.
3. Run the migration against the child branch (see below) before exposing it.
4. Open the child branch's **Data API** settings and enable the Data API. Expose
   only the `matchbrief` schema. Do not expose `neon_auth`, `public` or any
   other schema. Copy the exact Data API URL shown for this branch:
   `https://<child-endpoint-id>.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1`.
5. Open the child branch's **Auth** settings and provision Neon Auth / Better
   Auth. Configure:
   - email/password enabled;
   - required email verification;
   - OTP delivery through Neon's shared sender (no paid email provider);
   - the organization plugin enabled;
   - trusted origins containing exactly
     `https://matchbrief-pilot.onrender.com` (plus a localhost origin only if
     local browser testing needs it).
6. Copy the child branch's public Auth base URL and JWKS URL. They will look
   like `https://<child-auth-host>/aivendormap/auth` and
   `.../auth/.well-known/jwks.json`. Do not copy the default branch values.
7. Put the child branch's public Auth and Data API URLs in
   `marketplace/runtime-config.js` (or inject the same public object at build
   time). Never put the child branch's connection string there.
8. Re-run the smoke test after the origin update.

## Apply the migration to the child branch (owner-only)

Use a server-side connection string copied from the `matchbrief-staging` branch.
Never put this value in browser code, the repository or a static site
environment variable. Use a direct (non-pooled) connection for DDL.

```sh
export MATCHBRIEF_STAGING_DATABASE_URL="postgresql://..."
psql "$MATCHBRIEF_STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f marketplace/neon/migrations/0001_matchbrief_schema.sql
```

Before running it, confirm the connection is for the child branch, not the
default branch. After running it, confirm the `matchbrief` schema exists and
`neon_auth` is unchanged.

The migration is safe to run more than once. Re-running it updates functions,
policies and grants but does not delete business rows.

Rollback is deliberately not automated. If the schema must be removed, the
owner must take a backup and run a reviewed destructive statement in the Neon
console. This branch does not run that statement.

## Public browser configuration

The browser only receives public URLs and the non-secret payment flag. Copy
`marketplace/neon/runtime-config.example.js` to `marketplace/runtime-config.js`
and load it before the module scripts, or inject the same object at build time.

```js
window.MATCHBRIEF_CONFIG = {
  mode: "neon",
  neon: {
    authUrl: "https://<matchbrief-staging-auth-host>/aivendormap/auth",
    dataApiUrl: "https://<matchbrief-staging-data-api-host>/aivendormap/rest/v1",
  },
  flags: { PAYMENT_ENABLED: false, CONTACT_UNLOCK_ENABLED: true },
};
```

Both URLs must come from the `matchbrief-staging` child branch. The default
branch URLs are not valid for this pilot. Copy the exact
`https://...apirest.../<database>/rest/v1` URL shown in the child branch's Data
API settings. Do not guess it and do not substitute a database connection
string.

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

## Exact trusted-origin update required later

The default AIVendorMap branch currently trusts only:

```
https://aivendormap-preview.onrender.com
```

That entry belongs to the old branch. Do not add it to the MatchBrief child
branch unless the old preview is intentionally served by this branch.

On the `matchbrief-staging` child branch, after provisioning Auth, set the
trusted origins to include exactly:

```
https://matchbrief-pilot.onrender.com
```

If local browser testing needs it, also add the exact localhost origin used by
the local static server (for example `http://localhost:8000`). Do not use a wildcard. Do not use `https://*.onrender.com`. Do not use `http://` for the
Render preview.

If the Neon Data API enforces an allowed-origin list, add the same exact origin
there. The static site CSP already allows `https://*.neon.tech` in
`connect-src`; it does not allow arbitrary origins.

This branch does **not** change the remote Neon configuration. The child-branch
Auth/Data API provisioning and the origin update are owner actions performed
after CI is green and the preview URL is confirmed.

## Render static site

The separate Render Free Static Site is named `matchbrief-pilot`:

- Publish path: `marketplace`
- Preview URL: `https://matchbrief-pilot.onrender.com`
- Build command: `npm ci && npm run marketplace:check && npm run marketplace:test`
- The existing `aivendormap-preview` service remains attached to the old
  AIVendorMap branch and must not be repointed or disrupted.

The current Render static service's build command is
`npm run marketplace:check && npm run marketplace:test` with no `npm ci`. Once
the PGlite-backed tests are on the deployed branch, that build can fail because
`@electric-sql/pglite` is not installed. The owner cannot update the existing
static service's build settings through the available connector. After all PR
and CI tests pass, create a second free preview service with the exact build
command above and keep the current demo untouched.

The site is labelled **Pilot preview** and, when no backend is configured,
**Demo data**. It does not claim production status.

## Smoke test after the origin update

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

- No remote Neon setting was changed.
- No Render service was created, repointed or restarted.
- No Appwrite resource was created or modified.
- No payment method, paid tier, paid AI provider or billing setting was enabled.
- No Cloudflare change was made.
- No production data was written.
