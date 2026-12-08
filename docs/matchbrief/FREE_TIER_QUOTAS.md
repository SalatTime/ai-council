# Free-tier quota notes

## Rule

MatchBrief must stay inside the free tier. No paid upgrade, paid add-on, overage purchase or paid fallback is allowed. If a required quota is unknown, stale or exhausted, the feature must fail closed.

## Current staging: Neon Free

The pilot uses the existing Neon Free project `aivendormap-cloud`
(`curly-mode-97320160`) and database `aivendormap`, on the dedicated child
branch `matchbrief-staging` (`br-broad-dream-bhmo7ajm`), endpoint
`ep-lucky-shape-bhptx11e` (min and max compute each 0.25 CU). The legacy
AIVendorMap default branch is `br-rapid-cell-bhjsgto7` / `ep-winter-pond-bhi21lol`
and must not receive MatchBrief writes. The pilot adds one schema, `matchbrief`,
and does not create a new project, branch or paid add-on.

Neon Auth and the Neon Data API are part of the existing project, enabled on the
child branch. The pilot uses Neon's shared sender for verification and
password-reset OTPs. No paid email provider is connected.

Free usage was still within the project quota at the last check. Do not claim
that the quota renews on an hourly timer; renewal timing was not verified.

Read-only branch metadata on 2026-12-08 (`br-broad-dream-bhmo7ajm`):

| Metric | Measured | Published Free limit |
| --- | --- | --- |
| `logical_size` | 33,267,712 bytes (~31.7 MiB) | 1 GB Postgres storage per project |
| `data_transfer_bytes` | 819,514 bytes (~0.78 MiB) | 5 GB public egress per project per month |
| Compute | auto-suspend after 5 min idle, resume in a few hundred ms | 100 CU-hours per project per month |
| Branches | one child branch in use | 10 branches per project |

This is a point-in-time measurement, not a billing statement. Do not publish a
remaining monthly quota or an account plan from it; the control-plane usage
above is not sufficient to compute either.

Verify these values in the Neon console before inviting real pilot users:

- [ ] Plan name and billing status (must be Free; no payment method).
- [ ] Project storage used by `matchbrief`.
- [ ] Compute hours and autosuspend behaviour.
- [ ] Data API request quota and rate limits.
- [ ] Auth monthly active users and session limits.
- [ ] Email OTP delivery quota on the shared sender.
- [ ] Branch and database limits.
- [ ] Any platform-level abuse protection.

Official reference: <https://neon.com/pricing> (verify the current page; do not
rely on this document for numeric limits).

The `matchbrief` schema adds 13 tables and a set of functions. It is small
compared with the free storage allowance, but the practical limits for a pilot
are Data API requests, Auth users and OTP delivery.

## Legacy: Appwrite free tier

The owner reports that the existing Appwrite project is already at its free
database/site allowance and has only 1 TablesDB, 2 Functions and 1 Site. It also
contains the old AI Council staging database. It must not be used for MatchBrief.

Do not provision or modify Appwrite. The Appwrite sections below are legacy
reference only.

## What to verify before provisioning (legacy Appwrite)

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

The Neon `matchbrief` schema contains 13 tables and a set of RPCs. The legacy
Appwrite schema contained 14 collections and roughly 150 attributes plus
indexes. The practical limits for a pilot are usually:

- Data API requests and function execution time
- database storage and compute hours
- Auth users and OTP delivery
- site bandwidth and deployments (Render free static)

The pilot must not claim a production launch until these are measured with
fictitious test data.

## Fail-closed behaviour when a quota is unknown

| Feature | Behaviour |
| --- | --- |
| Provider directory read | May remain read-only. |
| Buyer brief distribution | Disabled if the Data API or RPC quota is unavailable. |
| Contact unlock | Disabled if the Data API or RPC quota is unavailable. |
| Moderation | Disabled unless the database-owned admin flag is set. |
| Password recovery email | Disabled if the Neon shared sender is unavailable. |
| Site deployment | Not performed by this branch. |

## Verification record

| Item | Verified value | Date | Verified by | Notes |
| --- | --- | --- | --- | --- |
| Neon plan |  |  |  | Must be Free; no payment method. |
| Project storage |  |  |  | `matchbrief` schema only. |
| Data API quota |  |  |  | Requests and rate limits. |
| Auth users |  |  |  | Monthly active users. |
| OTP delivery |  |  |  | Shared sender. |
| Render static site |  |  |  | `matchbrief-pilot`, free plan. |

Do not fill this table with guesses. Leave it blank until the owner checks the console.

## No paid fallback

If a free quota is exhausted:

1. Stop the affected feature.
2. Keep the read-only surfaces and the local demo available.
3. Record the blocker.
4. Do not upgrade, purchase credits, enable overages or switch to a paid provider.
