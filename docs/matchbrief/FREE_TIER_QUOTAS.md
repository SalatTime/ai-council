# Free-tier quota notes

## Rule

MatchBrief must stay inside the free tier. No paid upgrade, paid add-on, overage purchase or paid fallback is allowed. If a required quota is unknown, stale or exhausted, the feature must fail closed.

## Current reported constraint

The owner reports that the existing Appwrite project is already at its free database/site allowance. That project also contains the old AI Council staging database. It must not be used for MatchBrief.

Do not assume that creating a second database in the same project is available. Verify it in the Appwrite console before provisioning anything.

## What to verify before provisioning

Record the current values from the Appwrite console and the official pricing page. Do not copy stale numbers from a blog post.

- [ ] Plan name and billing status (must be Free; no payment method).
- [ ] Number of projects allowed.
- [ ] Number of databases allowed.
- [ ] Collections per database.
- [ ] Attributes per collection.
- [ ] Indexes per collection.
- [ ] Documents per collection/database.
- [ ] Database read/write operations.
- [ ] Function count and execution minutes/invocations.
- [ ] Function bandwidth and build minutes.
- [ ] Sites count, deployments, bandwidth and build minutes.
- [ ] Auth users and sessions.
- [ ] Email/messaging quota (password recovery).
- [ ] Any platform-level rate limits or abuse protections.

Official reference: <https://appwrite.io/pricing> (verify the current page; do not rely on this document for numeric limits).

## MatchBrief resource estimate

The schema contains 14 collections and roughly 150 attributes plus indexes. This is a moderate schema. The practical limits for a pilot are usually:

- function executions and bandwidth
- database documents and operations
- site bandwidth and deployments
- auth users

The pilot must not claim a production launch until these are measured with fictitious test data.

## Fail-closed behaviour when a quota is unknown

| Feature | Behaviour |
| --- | --- |
| Provider directory read | May remain read-only. |
| Buyer brief distribution | Disabled unless the function quota is verified. |
| Contact unlock | Disabled unless the function quota is verified. |
| Moderation | Disabled unless the function quota is verified. |
| Password recovery email | Disabled if email delivery is not configured. |
| Site deployment | Not performed. |

## Verification record

| Item | Verified value | Date | Verified by | Notes |
| --- | --- | --- | --- | --- |
| Appwrite plan |  |  |  |  |
| Separate database allowed |  |  |  |  |
| Function quota |  |  |  |  |
| Site quota |  |  |  |  |
| Auth user quota |  |  |  |  |
| Email quota |  |  |  |  |

Do not fill this table with guesses. Leave it blank until the owner checks the console.

## No paid fallback

If a free quota is exhausted:

1. Stop the affected feature.
2. Keep the read-only surfaces and the local demo available.
3. Record the blocker.
4. Do not upgrade, purchase credits, enable overages or switch to a paid provider.
