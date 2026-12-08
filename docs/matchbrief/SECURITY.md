# Security model

## Scope

MatchBrief is a pilot. This document describes the controls implemented in the repository and the controls that must be verified before real personal data is processed. It is not a certification, audit report or legal opinion.

## Contact privacy

The central privacy rule is:

> A provider never receives buyer contact details until the buyer explicitly approves that specific intro.

Implementation:

- Buyer briefs and buyer contacts are separate records.
- The public brief, matches and provider opportunities contain no contact fields.
- `mb_request_contacts` is owner-only.
- `mb_intro_shares` is server-written and readable only by the buyer and the approved provider.
- The browser's provider opportunity view returns `contactUnlocked: false` and `contact: null` unless an approved share exists.
- The protected function checks the buyer ownership and the `requested` state before creating a share.
- If `CONTACT_UNLOCK_ENABLED` is false, the unlock fails closed.

## Authentication

- Appwrite Auth is the reference authentication provider.
- Passwords are never stored in this repository.
- The demo store hashes passwords with Web Crypto and a random salt; it is a browser sandbox, not a production identity system.
- The browser client uses the session cookie only. It never sends an API key.
- Server-side function calls use the Appwrite execution endpoint and the user's session; the function receives the user ID from Appwrite.

## Authorization

- Collection permissions are the outer bound.
- Document permissions are the inner bound, scoped to user IDs.
- Ownership is re-checked in the protected function for:
  - opportunity ownership before an intro request
  - buyer ownership before approving or declining an intro
  - admin label before moderation
- Cross-account reads and writes are rejected. The test suite includes cross-tenant cases.
- The admin label is checked with the Appwrite Users API, not a hidden UI field.

## Input validation and abuse controls

- Runtime validators for briefs, contacts, provider profiles, abuse reports and contact messages.
- Control characters are stripped; text is trimmed and length-limited.
- URLs must be HTTPS.
- Emails are normalized and checked.
- Honeypot fields block obvious bots.
- Link floods, repeated characters, all-caps text and repetitive text are flagged or blocked.
- Duplicate briefs inside a ten-minute window are rejected.
- Rate limits:
  - 5 buyer briefs per hour
  - 10 intro requests per day
  - 3 abuse reports per hour
  - 3 contact messages per hour
- Server-side rate limits are stored in `mb_rate_limits` by the protected function. Client-side limits are a UX convenience only.

## Data minimisation

MatchBrief does not ask for:

- passwords or API keys for other systems
- customer files or raw datasets
- identity documents
- payment card data
- endpoint telemetry, keystrokes or screen recordings
- raw prompts or model inputs

The buyer brief and provider profile forms explicitly warn users not to submit secrets or confidential files.

## Audit

- Account, brief, intro, verification, moderation and export actions create audit events.
- In production, audit events are written by the protected function to `mb_audit_log` with no client read or write permission.
- Audit events should be append-only. A future production hardening step is to add a retention policy and, where required, an external immutable log sink.
- Audit events do not include buyer contact details.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| Appwrite not configured | Clearly labelled local demo only; no remote writes. |
| Matching function disabled | Buyer brief not submitted; no provider distribution. |
| Contact unlock disabled | No contact share; no contact reveal. |
| Admin function disabled | Moderation actions unavailable. |
| Provider pending/suspended | Excluded from directory and matching. |
| Invalid or expired session | Protected pages redirect to sign-in; function returns 401. |
| Rate limit exceeded | 429 response; no write. |
| Missing buyer approval | Provider view stays locked. |

## Known limitations

- No independent penetration test has been performed.
- No SOC 2, ISO 27001 or similar certification is claimed.
- Email delivery for password recovery depends on backend configuration.
- No production Appwrite project or function has been provisioned by this work.
- No payment processing is enabled.
- The local demo stores hashed passwords and fictitious data in the browser; it must not be used for real personal data.

## Reporting a vulnerability

Use the contact page with the topic "Security". Do not access other users' data, disrupt the service, or publish details before the operator has had a reasonable chance to respond.
