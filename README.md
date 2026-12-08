# AIVendorMap — Approve AI at work

A cloud-first, multilingual SaaS concept for small organisations that need a simple, auditable way to review employee requests for AI tools.

AIVendorMap focuses on one workflow: employee request → explainable review prompts → human approval → permitted-use catalogue → periodic review and audit export.

## Current branch status

This branch adds an interactive guided demo at web/aivendormap/. It uses fictitious sample data in memory only. Demo actions are temporary; no cloud persistence, user authentication, employee invitation, public request link or live workspace is available yet.

The deterministic review engine is in src/aivendormap-core.js. Unit tests cover review hints, human decision requirements, conditional approval, expiry, revocation and workspace role checks.

The initial Supabase schema and RLS scaffolding are in supabase/migrations/. It has not been applied to a remote project. No Supabase project is connected and no service-role credential is present.

## Product principles

- Human decisions only; no automatic approvals or legal-risk scoring.
- No employee monitoring agents, browser surveillance or invasive telemetry.
- Do not collect raw prompts, customer files, passwords, API keys or authentication tokens.
- No claim of compliance certification or legal/security advice.
- English, French and Arabic experience with RTL support.
- Payments disabled; displayed Free / Starter / Team plans are proposed pricing hypotheses only.

## Preview the demo

Serve the repository web/ directory using a static HTTP server and open the aivendormap/ route. There is no build step or external JavaScript dependency.

## Backend gate

A dedicated Supabase project must be connected before enabling real accounts or persistent data. Set only public client configuration values:

- VITE_SUPABASE_URL
- VITE_SUPABASE_ANON_KEY

Never expose a service-role key in browser code. Apply and review the migration only in an isolated Supabase project. Verify cross-workspace row-level security, anonymous access restrictions, audit events and public request-link rate limits before inviting real users.

The current Appwrite project and council-core database belong to the earlier AI Council prototype and must not be reused for AIVendorMap. Cloudflare free quota is exhausted. No paid APIs, paid hosting, domain registration, billing or auto-recharge is enabled.

See docs/AIVENDORMAP_OVERVIEW.md and docs/AIVENDORMAP_SECURITY.md.
