# AIVendorMap backend scaffolding

This branch (`product/aivendormap`) contains backend-only work for AIVendorMap. The
UI lives on `product/aivendormap-ui` / Draft PR #58 and is not modified here.

AIVendorMap records an organisation's own human decisions about AI tools. It is a
workflow product, not legal advice, not a compliance certification, and not an AI
model or chatbot.

## What this branch adds

| File | Purpose |
| --- | --- |
| `supabase/migrations/202612080002_aivendormap_backend_hardening.sql` | RLS corrections, grants, integrity triggers, audit triggers, decision/revocation RPCs, and the anonymous `submit_public_request` RPC. |
| `src/aivendormap-supabase-adapter.js` | Dedicated Supabase adapter with an injected client, tenant checks, row mapping, and RPC calls. |
| `supabase/functions/public-request/index.ts` | Edge Function scaffold for the secure public request-link endpoint. |
| `supabase/functions/public-request/validate.js` | Dependency-free public payload validation shared with tests. |
| `supabase/tests/rls_isolation_test.sql` | pgTAP cross-tenant, role, audit, and public-link scope tests. |
| `tests/aivendormap-supabase-adapter.test.js` | Adapter unit tests with a fake Supabase client. |
| `tests/aivendormap-backend-security.test.js` | Static security checks over the migration, Edge Function, adapter, and SQL tests. |

### Dependency on PR #58

The hardening migration is a follow-up to
`202612080001_aivendormap_initial_schema.sql` from PR #58. Apply the base migration
first, then this one. Nothing here has been applied to a remote project.

## Security model

### Tenant isolation

Every tenant table has RLS enabled by the base migration. This branch corrects the
policies that were too broad:

- `tool_requests`: members can read only their own requests; owner/admin/reviewer can
  read the workspace queue.
- `ai_tools`: members can read only active approved tools (`status` approved, not
  revoked, `review_at` in the future); reviewers and above can read all records.
- `workspace_members`: members can read their own membership row; reviewers and above
  can read the team.
- `audit_events`: reviewer-only, select-only. There is no authenticated update/delete.
- `request_links`: admin-only select. Creation and revocation go through audited RPCs.

### Roles

`owner` > `admin` > `reviewer` > `member`.

- Reviewers and above decide requests.
- Admins and above manage policies, links, and members.
- Only owners can grant or modify the owner role.
- The last owner cannot be removed or demoted.
- `owner_id` cannot be changed through the API; owner transfer is not supported in
  this version.

### Anonymous access

Anonymous users have **no table grants**. The only anonymous entry point is:

```sql
public.submit_public_request(p_token text, p_payload jsonb)
```

It validates a SHA-256 token hash, expiry, revocation flag, lifetime request cap, and a
per-link rate-limit window. It inserts exactly one minimal `tool_requests` row and
returns only `{ok, requestId}` to the database caller. The Edge Function does not
forward the request id or any workspace data to the browser.

### Request-link tokens

- 32 random bytes generated with `extensions.gen_random_bytes(32)`.
- Stored only as a 64-character SHA-256 hex hash (`token_hash`).
- A short hash prefix (`token_prefix`) is stored for admin identification.
- Token comparison uses `app_private.constant_time_equal` over fixed-length hashes.
- The raw token is returned once by `create_request_link` and is never stored.
- `token_hash` is excluded from authenticated column grants; admins can read link
  metadata but not the stored hash.
- Link audit events contain the label only, never the hash or prefix.

### Decision and lifecycle controls

`decide_request` and `revoke_approval` are `SECURITY DEFINER` with
`set search_path = ''`. They re-check the caller's workspace role and require an
explicit reason. Approvals require:

- at least one allowed data class;
- allowed data classes to be a subset of the requested data classes;
- a future review/expiry date;
- conditions when the decision is `approve_with_conditions`.

Approving creates or updates the corresponding `ai_tools` catalogue row. Rejecting or
asking for more information revokes any existing catalogue row. `expire_due_approvals`
moves overdue approvals to `expired`; expired and revoked approvals are not shown as
approved.

### Audit trail

Triggers record:

- request creation and decision changes;
- tool creation, status changes, and removal;
- member additions, role changes, and removals;
- policy updates;
- link creation and revocation.

`audit_events` has no authenticated update or delete grant.

## Adapter usage

The adapter accepts an authenticated Supabase client. It never creates a client and
never uses a privileged key.

```js
import { createClient } from "@supabase/supabase-js";
import { createSupabaseAdapter } from "./src/aivendormap-supabase-adapter.js";

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);
const adapter = createSupabaseAdapter(supabase);

await adapter.getSession();
const requests = await adapter.listRequests(workspaceId);
await adapter.decideRequest(workspaceId, requestId, {
  kind: "approve_with_conditions",
  reason: "Managed plan with a named owner.",
  conditions: "Internal material only.",
  allowedDataClasses: ["internal"],
  allowedUseCases: "Drafting and summarising internal notes.",
  reviewDueDays: 90,
});
```

The adapter derives the active workspace from `workspace_members` and rejects a
mismatched workspace id with `TENANT_ACCESS_DENIED`. RLS and the RPCs remain the
authoritative controls.

## Edge Function deployment (not executed)

1. Create a dedicated Supabase project only after owner approval.
2. Apply `202612080001_aivendormap_initial_schema.sql`, then
   `202612080002_aivendormap_backend_hardening.sql`.
3. Set Edge Function secrets:
   - `SUPABASE_URL` (project URL)
   - `SUPABASE_ANON_KEY` (public anon key)
   - `PUBLIC_REQUEST_ALLOWED_ORIGIN` (the exact web origin)
4. Deploy `supabase/functions/public-request` with JWT verification disabled for this
   function only, because it is the anonymous intake path. The RPC enforces the link
   scope.
5. Test with two workspaces, a member, a reviewer, an admin, an owner, and an anonymous
   client before enabling live use.

Do not put a service-role key in browser configuration, Edge Function client code, or
this repository.

## Tests

Node tests (also run by the existing `node --test` CI job):

```sh
node --test tests/aivendormap-supabase-adapter.test.js tests/aivendormap-backend-security.test.js
npm run check
```

SQL tests (disposable local/test database only):

```sh
supabase start
supabase db reset
supabase test db
```

Or with psql against the local test database:

```sh
psql "$DATABASE_URL" -f supabase/tests/rls_isolation_test.sql
```

If direct `auth.users` inserts are blocked, create the six test UUIDs through the Auth
Admin API and rerun the script. The script covers:

- member/workspace/request/tool/audit isolation;
- cross-tenant insert and update denial;
- reviewer queue and audit access;
- admin-to-owner escalation denial;
- owner role changes;
- anonymous table-access denial;
- valid, expired, revoked, invalid, rate-limited, and secret-shaped public requests;
- public request linkage and audit creation.

## Free-tier and provisioning notes

- Supabase free-tier limits and Edge Function quotas must be re-checked at provisioning
  time; this document does not guarantee current limits.
- No remote Supabase project, migration run, Edge Function deployment, payment provider,
  domain registration, or production change has been made.
- The existing Appwrite `council-core` database is unrelated and must not be reused.
- `PAYMENTS_ENABLED` remains false; no checkout exists in this backend work.

## Known limitations and next safe actions

- The Edge Function is a scaffold; it has not been type-checked with Deno or deployed.
- The SQL tests require a disposable Supabase instance and have not been executed here.
- Owner transfer, SSO, enterprise integrations, and automated provisioning are out of
  scope.
- Next safe action: run the SQL test suite on a disposable local Supabase instance,
  then review the adapter against the merged UI branch before any remote provisioning.
