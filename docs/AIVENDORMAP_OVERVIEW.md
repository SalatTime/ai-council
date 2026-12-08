# AIVendorMap

**Approve AI at work, without the enterprise overhead.**

AIVendorMap is a cloud-first SaaS concept for small organisations that need a simple, auditable way to review employee requests for AI tools.

It is not an AI model, chat assistant, employee surveillance agent, marketplace, or legal compliance certification product.

## The core workflow

1. An employee requests an AI tool or an AI-enabled feature and explains the business purpose, expected data classes, connectors, account type, autonomy and expected cost.
2. A deterministic reviewer guide highlights the exact reasons that deserve attention. It does not assign a legal risk score or make an approval decision.
3. A human owner, admin or reviewer asks for more information, approves, approves with conditions, or rejects.
4. An approved tool is listed with its vendor plan, owner, approved use, allowed data classes, prohibited data, review date and conditions.
5. The organisation can revisit, expire or revoke an approval and export its decision history.

## Product principles

- **Human decision, always.** Hints never auto-approve or auto-reject.
- **No surveillance.** No employee endpoint agents, browser monitoring extensions or invasive telemetry.
- **Minimum data.** Do not collect raw prompts, customer files, passwords, API keys or authentication tokens.
- **Explainable prompts.** Every review hint has a plain-language reason and suggested next step.
- **No compliance promises.** The product records an organisation's own decisions. It is a workflow aid, not legal or security advice, and does not certify compliance.
- **Cloud-first.** A real workspace backend is required for accounts and persisted records. There is no local/offline inference component.

## Current implementation status

The web/aivendormap/ route is an interactive guided demo. It uses clearly marked fictitious sample records held in memory for the current page session. Actions in demo mode are temporary; nothing is written to a database or presented as permanently saved.

The core decision-hint and state-transition functions are in src/aivendormap-core.js, with tests in tests/aivendormap-core.test.js.

The initial Supabase schema and tenant-level Row Level Security policies are in supabase/migrations/. They are scaffolding only. No remote Supabase project has been created or connected and the migration has not been applied anywhere.

## Connect a real backend

After the owner connects a dedicated Supabase project:

1. Confirm the project is separate from the existing AI Council project and database.
2. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to the project's public client values. Never put a service-role key in browser configuration.
3. Review the migration and public-link flow with two test workspaces and different users.
4. Verify RLS isolation and audit event behaviour from authenticated and anonymous clients.
5. Add a server-side Edge Function for public employee request links. It must accept only a hashed, expiring, rate-limited token and create one request. Anonymous clients must never be able to read workspace data, members, requests, policies, catalogue items or audit events.

Do not enable live workspaces until those tests pass. Demo mode must remain visibly distinct from cloud persistence.

## Monetisation hypothesis

The proposed Free / Starter / Team tiers are for customer interviews and price testing only. No checkout, billing integration or subscriptions are enabled. Pricing is not yet validated and revenue is not guaranteed.

## Run the current static demo

Serve the repository web/ directory with any static HTTP server and open /aivendormap/. The product demo has no build step and no external JavaScript dependencies.

## Security notes

- PAYMENTS_ENABLED remains false.
- Supabase service-role credentials must remain server-side only.
- Appwrite council-core is an unrelated AI Council staging database and must not be reused for this product.
- Cloudflare's free allowance was reported exhausted; no Cloudflare hosting or AI API is used by this implementation.
- Vercel Hobby previews are not treated as commercial production hosting.
