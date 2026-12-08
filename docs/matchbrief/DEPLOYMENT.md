# Deployment notes

## Status: Neon staging prepared, not launched

This branch prepares a Neon-backed staging path. It does **not** change remote
Neon settings, deploy a production service, enable billing or write production
data. The exact Neon runbook, public configuration and the trusted-origin update
are in [NEON_STAGING.md](NEON_STAGING.md).

MatchBrief staging is the child branch `matchbrief-staging`
(`br-broad-dream-bhmo7ajm`, endpoint `ep-lucky-shape-bhptx11e`), not the legacy
AIVendorMap default branch `br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol`.
Remote Auth, the Data API and the `matchbrief` schema are present on the child
branch. The static Render preview still serves parent commit `52a44d1`, so PR
#61 is not deployed.

The following remain intentionally untouched:

- no remote Neon project, branch, role, trusted origin or Data API setting was changed
- no Appwrite database, collection, site or function was created or modified
- no Render service was repointed or restarted
- no domain was purchased
- no paid hosting, paid tier, paid AI provider or billing setting was enabled
- no Cloudflare change was made
- no production or destructive database operation was run

The existing Appwrite project is on the free tier and holds the old AI Council
resources. Do not add MatchBrief collections to it and do not use
`council-core` tables. The Appwrite sections below are legacy reference only.

## Support inbox boundary

`contact.html` is the supported contact path. Do not publish a placeholder
support email address. Anonymous and signed-in submissions are stored in
`matchbrief.contact_messages`; only an authenticated user JWT links
`sender_user_id`, and only admins can read the inbox through
`admin_contact_messages()` / `admin_resolve_contact_message()`. Client roles
have no direct table access. Signed-in users can export and delete their own
support messages through the normal data controls.

## Neon staging path (current)

MatchBrief staging is the dedicated **child** branch `matchbrief-staging`
(`br-broad-dream-bhmo7ajm`), endpoint `ep-lucky-shape-bhptx11e`, in project
`aivendormap-cloud` (`curly-mode-97320160`), database `aivendormap`. Its parent
is `br-rapid-cell-bhjsgto7`.

`br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol` is the legacy AIVendorMap
parent/default branch. Never run the `matchbrief` migration there, never point
MatchBrief Auth or Data API traffic at it, and never write MatchBrief rows
there. Never run a destructive statement on a branch you have not confirmed
with the owner.

Read-only checks on 2026-12-08 show the child branch already has the
`matchbrief` schema, Neon Auth and the Data API with only `matchbrief` exposed.
The static Render preview still serves parent commit `52a44d1`; PR #61 is not
deployed. This repository did not change any remote setting.

1. If the migration must be re-applied, use a server-side connection string from
   the child branch (`br-broad-dream-bhmo7ajm`, endpoint
   `ep-lucky-shape-bhptx11e`) and `psql -v ON_ERROR_STOP=1`. The migration is
   idempotent and only adds the `matchbrief` schema.
2. Confirm Neon Auth is configured on the child branch and the Data API exposes
   only the `matchbrief` schema. Do not expose `neon_auth`, `auth` or `public`.
   `db_extra_search_path` is `matchbrief` only; readback also confirms
   `db_anon_role` `anon`, `db_max_rows` `100`, OpenAPI disabled, CORS exactly
   the pilot origin, aggregates off and server timing off.
3. Confirm `marketplace/runtime-config.js` contains the public child-branch Auth
   and Data API URLs and `PAYMENT_ENABLED: false`.
4. The child branch already lists exactly one trusted origin,
   `https://matchbrief-pilot.onrender.com`, with localhost disabled. No origin
   change is needed. Do not add `https://aivendormap-preview.onrender.com` or
   use a wildcard.
5. Serve `marketplace/` from the existing `matchbrief-pilot` Render Free Static
   Site. Keep auto-deploy off and trigger the preview manually after the PR is
   integrated. Use `npm run marketplace:check && npm run marketplace:test`; the
   runner self-installs the locked PGlite dependency when it is missing. Do not
   create a second Render service, do not change the service branch from this
   task, and do not repoint or disrupt `aivendormap-preview`.
6. Run the smoke test in [NEON_STAGING.md](NEON_STAGING.md) after a preview
   deploy.

Public browser configuration:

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

Never put `DATABASE_URL`, `MATCHBRIEF_STAGING_DATABASE_URL`, `NEON_API_KEY`,
`PGPASSWORD` or a service-role token in this file. The browser must never
receive a database connection string.

## Legacy Appwrite path (do not provision)

The following notes describe the previous reference design. They are retained
so the old AIVendorMap/AI Council paths remain intact. Do not provision new
Appwrite resources for this pilot.

## Preconditions before any deployment

1. The owner confirms a **separate** MatchBrief Appwrite project or database is allowed within the free-tier quota.
2. The owner verifies the current Appwrite free plan limits in the console and records them in [FREE_TIER_QUOTAS.md](FREE_TIER_QUOTAS.md).
3. A backup of the existing Appwrite site and any data that would be replaced is taken by the previous deployment owner.
4. A rollback deployment is available and tested.
5. The complete MatchBrief static preview passes local checks at 320, 360, 768, 1024 and 1440 widths.
6. No secret is present in the repository or browser source.
7. The owner explicitly approves the staged site replacement.

## 1. Prepare the public configuration

The browser only needs the public Appwrite endpoint and project ID. Create a deployment-specific `marketplace/js/config.js` or inject these values at build/hosting time:

```js
export const config = mergeConfig({
  mode: "appwrite",
  appwrite: {
    endpoint: "https://cloud.appwrite.io/v1",
    projectId: "PUBLIC_PROJECT_ID",
    databaseId: "matchbrief",
  },
  flags: {
    PAYMENT_ENABLED: false,
    CONTACT_UNLOCK_ENABLED: false,
    MATCH_FUNCTION_ENABLED: false,
    PROVIDER_DISTRIBUTION_ENABLED: false,
    ADMIN_FUNCTION_ENABLED: false,
  },
});
```

Do not put `APPWRITE_API_KEY` in this file. Do not put any server secret in the browser.

## 2. Provision the separate database (owner-only, dry-run first)

```sh
node scripts/provision-matchbrief-appwrite.mjs
```

This prints the plan and writes nothing. To apply, the owner must set:

```sh
export APPWRITE_ENDPOINT="https://cloud.appwrite.io/v1"
export APPWRITE_PROJECT_ID="..."
export APPWRITE_API_KEY="..."                  # server-side only
export MATCHBRIEF_PROVISION_ACK="create-separate-matchbrief-db-only"
node scripts/provision-matchbrief-appwrite.mjs --apply
```

The script is additive: it creates the `matchbrief` database and `mb_*` collections, skips existing resources, and never deletes or updates an existing collection. It refuses any database other than `matchbrief` and any collection ID that does not start with `mb_`.

## 3. Deploy the protected function

Build the shared core first:

```sh
npm run marketplace:build:functions
```

Deploy `marketplace/functions/matchbrief-api/` with the Appwrite CLI or console. Set server-side environment variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `APPWRITE_ENDPOINT` | yes | Appwrite API endpoint. |
| `APPWRITE_PROJECT_ID` | yes | Project ID. |
| `APPWRITE_API_KEY` | yes | Server-side key with only the permissions the function needs. Never expose it. |
| `APPWRITE_DATABASE_ID` | yes | Must be `matchbrief`. |
| `MATCHBRIEF_MATCH_ENABLED` | yes | `true` only after quota and permissions verification. |
| `MATCHBRIEF_CONTACT_UNLOCK_ENABLED` | yes | `true` only after contact-share review. |
| `MATCHBRIEF_ADMIN_ENABLED` | yes | `true` only after the admin label and moderation review. |

The function fails closed when a switch is not exactly `"true"`.

## 4. Enable the client flags in the verified order

1. `MATCH_FUNCTION_ENABLED: true` — buyer briefs can be distributed.
2. `CONTACT_UNLOCK_ENABLED: true` — providers can express interest and buyers can approve intros.
3. `ADMIN_FUNCTION_ENABLED: true` — moderation actions become available.

Do not enable `PAYMENT_ENABLED`. It must remain `false`.

## 5. Smoke test

Use fictitious data only:

1. Sign up as a buyer and submit a brief.
2. Confirm up to three matches appear with reasons.
3. Sign in as a provider linked to a matched directory profile.
4. Confirm the opportunity has no contact details.
5. Express interest.
6. Approve the intro as the buyer.
7. Confirm the provider sees only the approved contact record.
8. Confirm the audit log records the request and approval.
9. Suspend the provider as an admin and confirm it leaves the directory.
10. Confirm no payment/checkout network request was made.

## 6. Site replacement and rollback

Only after the smoke test:

1. Keep the previous Appwrite site deployment available.
2. Deploy the `marketplace/` directory as a static site.
3. Set the public `siteUrl` and canonical URLs to the verified hostname.
4. Verify the old site can be restored from the previous deployment.
5. Monitor errors and abuse reports.

If anything fails, restore the previous deployment immediately. Do not delete the previous site or database.

## 7. What not to do

- Do not deploy to the AI Council database.
- Do not add tables to `council-core`.
- Do not enable billing or create a checkout.
- Do not buy a domain.
- Do not use paid hosting or paid APIs.
- Do not commit a `.env` file or API key.
- Do not claim that verification is a security certification.
