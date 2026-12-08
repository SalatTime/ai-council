# AIVendorMap — backend and privacy design

## Tenant model

Every organisation has a workspaces row. Authenticated members are linked through workspace_members and assigned one of four roles:

- owner: workspace ownership and deletion.
- admin: team and policy administration.
- reviewer: review decisions and approved-tool records.
- member: create requests and read the workspace's approved catalogue.

Every workspace-owned table includes a workspace_id. The Supabase migration enables Row Level Security on every table and uses security-definer membership helpers with a locked search path. Policies are scoped to the current authenticated user and workspace.

## Data minimisation

Do not store:
- raw employee prompts or chat transcripts;
- passwords, API keys, access tokens or credentials;
- customer source files or full documents;
- unnecessary personal information;
- inferred employee productivity or behavioural profiles.

The request form should collect metadata about a proposed AI use, not the contents of the data that will be processed.

## Review hints are not a compliance score

Hints are deterministic prompts only. They identify restricted data, confidential or customer data, connectors, autonomous actions, external sharing, unmanaged accounts, unknown vendor terms, missing owner, unclear purpose and unknown cost. Every request still needs an explicit human decision.

No output should claim EU AI Act, GDPR, NIST, ISO or other legal/security compliance. An organisation remains responsible for its own legal and security review.

## Audit trail

The initial schema records request creation and decision changes through database triggers. Authenticated users can read workspace audit events but have no direct update/delete policy. Verify trigger behaviour and platform-level database-owner access before any live launch.

## Public request links

The schema stores a token hash, not a plaintext token, and intentionally exposes no anonymous table read/write policy. A dedicated server-side Edge Function is required before enabling public links. It must:
- compare a submitted token hash server-side;
- enforce expiry, revocation and a per-link request cap;
- validate request fields and limit request size;
- create one request only;
- return no workspace or catalogue data;
- rate-limit by link and coarse network controls;
- avoid logging request content or secrets.

Do not implement public links with a browser-exposed service-role key.

## Release gate

No real users or customer data until:
1. the dedicated backend is connected;
2. database migrations have been applied in an isolated project;
3. cross-tenant RLS tests pass with at least two workspaces;
4. anonymous requests cannot enumerate or read any data;
5. reviewer decisions and immutable audit trail are verified;
6. privacy notice and data retention/deletion process are reviewed.
