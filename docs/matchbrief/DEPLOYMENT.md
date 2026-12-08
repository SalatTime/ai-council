# Deployment notes

## Status: not deployed

This branch does **not** deploy anything. The following are intentionally untouched:

- no Appwrite database or collection was created
- no Appwrite site was replaced or repurposed
- no Appwrite Function was deployed
- no domain was purchased
- no paid hosting or paid API was enabled
- no payment provider was connected
- no production or staging deployment was run

The existing Appwrite project is reported to be at its free resource limit and contains the old AI Council staging database. Do not add MatchBrief collections to it. Do not use `council-core` tables.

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
