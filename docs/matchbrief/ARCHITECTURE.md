# Architecture

## Runtime shape

MatchBrief is a static, multi-page web application. It has no server-side rendering and no build step for the UI. The only server-side component in the reference design is the optional Appwrite Function `matchbrief-api`.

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

- If Appwrite is not configured, the client uses the clearly labelled local demo sandbox. It does not claim remote persistence.
- If Appwrite is configured but `MATCH_FUNCTION_ENABLED` is false, a buyer brief is not submitted and no provider receives it.
- If `CONTACT_UNLOCK_ENABLED` is false, no contact details are released.
- If `ADMIN_FUNCTION_ENABLED` is false, moderation actions are unavailable.
- If the protected function environment switch is not exactly `"true"`, the function returns a disabled error before writing.
- If a provider is pending or suspended, the matching engine excludes it.
- If the buyer has not approved a specific intro, the provider opportunity view returns `contactUnlocked: false` and `contact: null`.

## Authentication and authorization

- Authentication is delegated to Appwrite Auth in the connected design.
- The browser never receives an Appwrite API key or server secret.
- Document permissions are scoped to user IDs. Collection permissions are the outer bound; document permissions are the inner bound.
- Ownership is checked again inside the protected function for intros, opportunities, contacts and moderation.
- The admin label is checked server-side with `users.get(userId)`; a browser label is only a UI convenience.

## Provider verification

1. Provider submits a private profile to `mb_providers`.
2. The profile is not public.
3. A moderator uses the protected admin action to publish a `mb_provider_directory` document with `verificationStatus: "verified"`.
4. Suspending a provider changes the directory status and removes it from matching and public reads.

## Exports and deletion

- Buyers and providers can export their data as JSON.
- CSV export covers briefs or opportunities.
- PDF export uses the browser print dialog with print styles.
- Demo data can be deleted from the browser.
- In a connected deployment, deletion is handled under the privacy notice; audit events may be retained for integrity and abuse prevention.

## What is deliberately not used

- No AI model provider or paid inference API.
- No endpoint monitoring, keystroke logging or employee surveillance.
- No third-party advertising tracker.
- No Appwrite database shared with AI Council or `council-core`.
- No Cloudflare Worker, paid hosting or paid data source.
