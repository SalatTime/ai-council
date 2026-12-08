# Architecture

## Neon staging architecture (current)

MatchBrief remains a static, multi-page web application. The current staging
path has no custom server component:

```
Browser (static pages + ES modules)
  ├── Neon Managed Auth (email/password, required email verification, OTP)
  ├── Neon Data API / PostgREST-compatible RPC calls
  │     ├── public_provider_directory / public_provider_by_slug (anon)
  │     ├── create_buyer_request, buyer_requests, buyer_intros
  │     ├── provider_profile, provider_opportunities_feed
  │     ├── express_interest, approve_intro, decline_intro
  │     ├── provider_membership, abuse reporting, export/delete
  │     └── admin_* RPCs gated by a database-owned admin flag
  └── deterministic matching preview (public directory only, no writes)

PostgreSQL schema `matchbrief` (separate from `neon_auth`)
  ├── RLS on every table, default deny
  ├── no client INSERT/UPDATE/DELETE grants
  ├── SECURITY DEFINER RPCs re-check auth.user_id()
  ├── server-side scoring and opportunity limits
  ├── anonymised provider opportunities
  ├── contact shares created only by buyer approval
  ├── rate limits and audit log
  └── no contact data in public or provider-readable tables
```

The browser never receives `DATABASE_URL`, a Neon API key or a service-role
token. It receives only the public Auth URL, the public Data API URL and
`PAYMENT_ENABLED: false`.

The staging backend is the child branch `matchbrief-staging`
(`br-broad-dream-bhmo7ajm`), not the default AIVendorMap branch. The default
branch must not receive the MatchBrief migration or Data API.

Provider opportunities are built from structured fields only: category,
capabilities, budget band, timeline, coverage, region, language and
availability. The buyer-written `projectTitle` and `projectSummary` are never
copied into provider-readable data because free-text can contain names, company
identifiers, email, phone or URLs. The buyer still sees the full text in their
own dashboard.

If Neon is configured but unavailable, the adapter fails closed with
`BACKEND_UNAVAILABLE`. It does not silently switch to the demo sandbox. The
demo sandbox is used only when no backend is configured and is always labelled
as demo data.

## Legacy Appwrite runtime shape

The following describes the previous reference design. It is retained for the
old AIVendorMap/AI Council paths and is not the current staging path.

```
Browser (static pages + ES modules)
  ├── public provider directory read
  ├── auth via Appwrite Auth (when configured)
  ├── deterministic matching preview (no network)
  └── protected function calls for:
        create brief + distribute matches
        express interest
        approve / decline intro
        moderation

Appwrite Function (matchbrief-api)
  ├── validates and rate-limits
  ├── reads verified provider directory
  ├── writes buyer request (no contact)
  ├── writes private contact record (owner only)
  ├── writes matches (buyer read)
  ├── writes anonymised opportunities (provider read)
  ├── writes intro requests (buyer + provider read)
  ├── writes approved intro share (buyer + provider read)
  └── writes audit events (server only)
```

## Why matching is deterministic

The product promise is that a buyer can understand why a provider appeared. A rules engine makes that possible without a model call, a paid API, a data broker or an unexplainable ranking. The same input always produces the same ordered output, which makes the result testable and auditable.

The engine is in `marketplace/js/matching.js` and is copied into the protected function by `scripts/build-marketplace-functions.mjs` so the preview and server use the same scoring logic.

## Data separation

### Neon `matchbrief` schema (current)

| Table | Who can read | Contact data |
| --- | --- | --- |
| `providers` | Owner only | Provider contact is private until published through the public projection. |
| `buyer_requests` | Buyer owner | No contact fields. |
| `request_contacts` | Buyer owner | Yes; never public and never in a provider opportunity. |
| `matches` | Buyer owner | No contact fields. |
| `provider_opportunities` | Provider owner | No contact fields; the brief is anonymised. |
| `intro_requests` | Buyer + that provider | No contact fields. |
| `intro_shares` | Buyer + that provider | Yes; written only by buyer approval. |
| `memberships` | Provider owner | No buyer data. |
| `abuse_reports` | Reporter owner + admin RPC | Reporter-provided only. |
| `contact_messages` | Admin RPC only; signed-in senders export/delete their own through RPCs | Contact form content, optionally linked to `sender_user_id` from the JWT. |
| `audit_log` | No client read | Metadata, no buyer contact. |
| `rate_limits` | No client read | Hashed keys. |
| `profiles` | Owner only | Display name and role. |

### Legacy Appwrite collections

| Collection | Who can read | Contact data |
| --- | --- | --- |
| `mb_provider_directory` | Public | No contact fields. |
| `mb_buyer_requests` | Buyer owner | No contact fields. |
| `mb_request_contacts` | Buyer owner | Yes; never public. |
| `mb_matches` | Buyer owner | No contact fields. |
| `mb_provider_opportunities` | Provider owner | No contact fields. |
| `mb_intro_requests` | Buyer + provider | No contact fields. |
| `mb_intro_shares` | Buyer + approved provider | Yes; server-written only. |
| `mb_memberships` | Provider owner | No buyer data. |
| `mb_abuse_reports` | Reporter owner + admin function | Reporter-provided only. |
| `mb_contact_messages` | Server only | Contact form content. |
| `mb_audit_log` | Server/admin function | Metadata, no buyer contact. |
| `mb_rate_limits` | Server only | Hashed keys. |

## Fail-closed rules

- If Neon is not configured, the client uses the clearly labelled local demo sandbox. It does not claim remote persistence.
- If Neon is configured but incomplete or unavailable, the client fails closed. It does not fall back to demo data.
- If the `matchbrief` RLS policy or grant does not allow a read, the client shows the error. It does not retry as an elevated role.
- If a provider is pending or suspended, the matching RPC excludes it.
- If the buyer has not approved a specific intro, the provider opportunity view returns `contactUnlocked: false` and `contact: null`.
- If the provider's opportunity allowance is zero, the match is recorded for the buyer but no provider opportunity is created.
- If `PAYMENT_ENABLED` is not false, services refuse to start.
- If the database-owned admin flag is false, every `admin_*` RPC returns `ADMIN_REQUIRED`.

## Authentication and authorization

- Authentication is delegated to Neon Managed Auth on the current staging path. The legacy Appwrite path is retained for old deployments.
- The browser never receives `DATABASE_URL`, a Neon API key, an Appwrite API key or any server secret.
- The Neon adapter keeps the JWT in memory only. It does not write tokens to `localStorage` or `sessionStorage`.
- Every write goes through a `SECURITY DEFINER` RPC. The RPC uses `auth.user_id()` and ignores user IDs submitted by the browser.
- RLS policies are default deny. Client roles have `SELECT` on owner-scoped tables only and no `INSERT`/`UPDATE`/`DELETE`.
- The admin flag lives in `matchbrief.profiles` and is checked inside the database. A browser label is only a UI convenience.
- Public directory reads use the `anon` role through a projection that omits contact data.
- Provider opportunities are anonymised at write time and again at read time.

## Provider verification

1. Provider submits a private profile through `submit_provider_profile`.
2. The profile starts as `pending` and is not public.
3. A moderator with the database-owned admin flag calls `admin_set_provider_status(..., 'verified')`.
4. The public directory RPC then returns the provider projection without contact data.
5. Suspending a provider changes the status and removes it from matching and public reads.

## Exports and deletion

- Buyers and providers can export their data as JSON through `export_my_data`.
- CSV export covers briefs or opportunities.
- PDF export uses the browser print dialog with print styles.
- Demo data can be deleted from the browser.
- In Neon mode, `delete_my_data` removes the caller's buyer/provider records,
  contact records, matches, intros, shares, memberships, abuse reports, rate-limit
  keys and the `profiles` row itself. Prior audit rows that carry the account id
  are removed. One non-identifying `account.data_deleted` event remains with
  `actor_user_id` and `target_id` set to null.
- Deletion is scoped to `auth.user_id()`; it cannot target another account.

## What is deliberately not used

- No AI model provider or paid inference API.
- No endpoint monitoring, keystroke logging or employee surveillance.
- No third-party advertising tracker.
- No Appwrite database shared with AI Council or `council-core`.
- No Cloudflare Worker, paid hosting or paid data source.
- No paid placement, paid tie-break or paid change to matching scores. Paid plans may only change limits, analytics, presets and workflow tools.
