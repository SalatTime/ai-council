# Neon staging runbook

Status: **staging configuration prepared, remote Neon settings not changed.**

This document describes the Neon path for MatchBrief. It does not authorise a
production launch, a paid resource, a billing change or a destructive database
operation.

Owner-confirmed staging state: the existing `matchbrief-pilot` Render service
serves this preview, Neon Managed Auth exists on the branch that serves the
pilot, and the public Auth/Data API origins must match the exact preview origin.
The staging-branch verification steps below are an owner runbook; this repository
has not changed any remote Neon setting. If the console already lists the exact
pilot origin, no trusted-origin change is needed.

## Staging resources

| Item | Value |
| --- | --- |
| Neon project | `aivendormap-cloud` (`curly-mode-97320160`) |
| Staging branch | `br-rapid-cell-bhjsgto7` (owner-confirmed for this pilot) |
| Database | `aivendormap` |
| Business schema | `matchbrief` (created by the migration, isolated from `neon_auth`) |
| Neon Auth on the staging branch | Configured by the owner; not changed by this branch |
| Data API on the staging branch | Configured by the owner; expose only `matchbrief` |
| Compute on the staging branch | Owner-managed Free plan; do not add paid compute |
| Static preview | `https://matchbrief-pilot.onrender.com` |

The public staging Auth URL is
`https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth`
and the JWKS URL is the same base plus `/.well-known/jwks.json`. These are
public values, not secrets. Never substitute a database connection string.

The owner-confirmed staging branch is the only branch this pilot may write to.
The repository does not assert that the business migration has already been
applied remotely; verify the `matchbrief` schema in the console before enabling
live features. This branch does not apply it.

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

## Verify Auth + Data API on the staging branch (owner-only)

The owner has already provisioned Managed Auth on the staging branch. These
steps are verification/recovery guidance; this repository has not changed the
remote Neon configuration. Do not add paid compute, a paid email provider or a
paid add-on.

1. Open the Neon Console for project `aivendormap-cloud` and confirm the
   selected branch is `br-rapid-cell-bhjsgto7`.
2. Confirm the Free-plan compute is active. Do not add a paid compute size,
   read replica or paid add-on.
3. Apply or verify the migration on this branch (see below) before enabling
   live features.
4. Confirm the **Data API** exposes only the `matchbrief` schema. Do not expose
   `neon_auth`, `public` or any other schema. The public URL must end in
   `/aivendormap/rest/v1`.
5. Confirm the **Auth** settings:
   - email/password enabled;
   - required email verification;
   - OTP delivery through Neon's shared sender (no paid email provider);
   - the organization plugin enabled;
   - trusted origins containing exactly
     `https://matchbrief-pilot.onrender.com` (plus a localhost origin only if
     local browser testing needs it).
6. Confirm the public Auth base URL and JWKS URL are the values above.
7. Confirm `marketplace/runtime-config.js` contains only public Auth and Data
   API URLs. Never put a database connection string there.
8. Re-run the smoke test after any origin update.

## Apply the migration to the staging branch (owner-only)

Use a server-side connection string copied from the owner-confirmed staging
branch (`br-rapid-cell-bhjsgto7`).
Never put this value in browser code, the repository or a static site
environment variable. Use a direct (non-pooled) connection for DDL.

```sh
export MATCHBRIEF_STAGING_DATABASE_URL="postgresql://..."
psql "$MATCHBRIEF_STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f marketplace/neon/migrations/0001_matchbrief_schema.sql
```

Before running it, confirm the connection is for the staging branch. After
running it, confirm the `matchbrief` schema exists and `neon_auth` is unchanged.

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

Both URLs must come from the owner-confirmed staging branch. Copy the exact
`https://...apirest.../<database>/rest/v1` URL shown in the Data API settings.
Do not guess it and do not substitute a database connection string.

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

If the Neon Auth console still lists only the old preview origin:

```
https://aivendormap-preview.onrender.com
```

add exactly this origin for the MatchBrief preview:

```
https://matchbrief-pilot.onrender.com
```

If the console already lists the exact pilot origin, no change is needed. The
owner must verify this in the console; this branch does not update it. Do not
add `https://aivendormap-preview.onrender.com` to a branch that does not serve
that old preview.

If local browser testing needs it, also add the exact localhost origin used by
the local static server (for example `http://localhost:8000`). Do not use a wildcard. Do not use `https://*.onrender.com`. Do not use `http://` for the
Render preview.

If the Neon Data API enforces an allowed-origin list, add the same exact origin
there. The static site CSP already allows `https://*.neon.tech` in
`connect-src`; it does not allow arbitrary origins.

This branch does **not** change the remote Neon configuration. Staging-branch
Auth/Data API verification and any origin update are owner actions performed
after CI is green and the preview URL is confirmed.

## Render static site

The existing Render Free Static Site is named `matchbrief-pilot`:

- Publish path: `marketplace`
- Preview URL: `https://matchbrief-pilot.onrender.com`
- Branch: `product/global-demand-marketplace` (the parent feature branch)
- Auto-deploy: off. Trigger the preview manually after the PR is integrated.
- Build command: `npm run marketplace:check && npm run marketplace:test`.
  The test runner installs the locked dev dependency once when
  `@electric-sql/pglite` is missing, so no separate install step is required.
- Do **not** create a second Render service. Do not repoint or disrupt the old
  `aivendormap-preview` service attached to the AIVendorMap branch.

The preview is a pilot staging surface, not production. The site is labelled
**Pilot preview** and, when no backend is configured, **Demo data**. It does not
claim production status.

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
