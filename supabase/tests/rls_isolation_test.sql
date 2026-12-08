-- AIVendorMap cross-tenant and public-link RLS tests (pgTAP).
--
-- Run ONLY against a disposable Supabase local/test database:
--
--   supabase start
--   supabase db reset
--   supabase test db          -- runs files in supabase/tests
--
-- or with psql against the local test database:
--
--   psql "$DATABASE_URL" -f supabase/tests/rls_isolation_test.sql
--
-- This script inserts test auth.users rows directly. If your Supabase version
-- blocks direct auth.users inserts, create the same UUIDs through the Auth
-- Admin API (supabase.auth.admin.createUser) and keep the UUIDs below.
--
-- It must never run against production.

begin;

create extension if not exists pgtap;

select plan(28);

-- ---------------------------------------------------------------------------
-- Fixtures (created as the migration/superuser role, before impersonation)
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, encrypted_password, email_confirmed_at)
values
  ('11111111-1111-4111-8111-111111111111', 'owner-a@test.example', '', now()),
  ('22222222-2222-4222-8222-222222222222', 'owner-b@test.example', '', now()),
  ('33333333-3333-4333-8333-333333333333', 'reviewer-a@test.example', '', now()),
  ('44444444-4444-4444-8444-444444444444', 'member-a@test.example', '', now()),
  ('55555555-5555-4555-8555-555555555555', 'admin-a@test.example', '', now()),
  ('66666666-6666-4666-8666-666666666666', 'invitee-a@test.example', '', now())
on conflict (id) do nothing;

insert into public.workspaces (id, name, owner_id)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Workspace A', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Workspace B', '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

insert into public.workspace_members (workspace_id, user_id, role)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333', 'reviewer'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '44444444-4444-4444-8444-444444444444', 'member'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '55555555-5555-4555-8555-555555555555', 'admin')
on conflict (workspace_id, user_id) do nothing;

insert into public.tool_requests (
  id, workspace_id, requester_id, vendor_name, product_name,
  business_purpose, expected_data_classes, status
)
values
  (
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '44444444-4444-4444-8444-444444444444',
    'Vendor A', 'Tool A', 'Business purpose for tool A', '{internal}', 'pending'
  ),
  (
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    '22222222-2222-4222-8222-222222222222',
    'Vendor B', 'Tool B', 'Business purpose for tool B', '{internal}', 'pending'
  )
on conflict (id) do nothing;

insert into public.ai_tools (
  workspace_id, vendor_name, product_name, business_owner,
  approved_use, allowed_data_classes, status, review_at
)
values
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Vendor A', 'Active Tool A', 'Owner A',
    'Internal drafting', '{internal}', 'approved', now() + interval '30 days'
  ),
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Vendor A', 'Expired Tool A', 'Owner A',
    'Internal drafting', '{internal}', 'approved', now() - interval '1 day'
  ),
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Vendor A', 'Revoked Tool A', 'Owner A',
    'Internal drafting', '{internal}', 'revoked', now() + interval '30 days'
  ),
  (
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Vendor B', 'Active Tool B', 'Owner B',
    'Internal drafting', '{internal}', 'approved', now() + interval '30 days'
  );

insert into public.request_links (
  workspace_id, token_hash, token_prefix, label, expires_at,
  max_requests, rate_limit_max, rate_limit_window_seconds
)
values
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    app_private.sha256_hex('valid-token-0123456789abcdef0123456789abcdef'),
    'validtok', 'Valid link', now() + interval '1 day', 5, 1, 3600
  ),
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    app_private.sha256_hex('expired-token-0123456789abcdef0123456789ab'),
    'expiredt', 'Expired link', now() - interval '1 day', 5, 5, 3600
  ),
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    app_private.sha256_hex('revoked-token-0123456789abcdef0123456789ab'),
    'revokedt', 'Revoked link', now() + interval '1 day', 5, 5, 3600
  );

update public.request_links set revoked_at = now() where label = 'Revoked link';

-- ---------------------------------------------------------------------------
-- Member in Workspace A: own requests only, active tools only, no audit
-- ---------------------------------------------------------------------------

select set_config('request.jwt.claims', json_build_object('sub', '44444444-4444-4444-8444-444444444444', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', true);
set local role authenticated;

select is(
  (select count(*)::int from public.workspaces),
  1,
  'member sees only the workspace they belong to'
);
select is(
  (select count(*)::int from public.tool_requests),
  1,
  'member sees only their own request'
);
select is(
  (select count(*)::int from public.workspaces where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  0,
  'member cannot see the other workspace'
);
select is(
  (select count(*)::int from public.tool_requests where workspace_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  0,
  'member cannot see the other workspace requests'
);
select is(
  (select count(*)::int from public.workspace_members),
  1,
  'member sees only their own membership row'
);
select is(
  (select count(*)::int from public.ai_tools),
  1,
  'member sees only active approved tools'
);
select is(
  (select count(*)::int from public.audit_events),
  0,
  'member cannot read the audit trail'
);
select throws_ok(
  $$ insert into public.tool_requests (
       workspace_id, requester_id, vendor_name, product_name,
       business_purpose, expected_data_classes, status
     ) values (
       'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
       '44444444-4444-4444-8444-444444444444',
       'Vendor X', 'Tool X', 'Cross tenant attempt purpose', '{internal}', 'pending'
     ) $$,
  '42501',
  null,
  'member cannot insert a request into another workspace'
);
select is(
  (
    with updated as (
      update public.tool_requests
      set status = 'approved'
      where id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      returning 1
    )
    select count(*)::int from updated
  ),
  0,
  'member cannot approve a request'
);

reset role;

-- ---------------------------------------------------------------------------
-- Reviewer in Workspace A: queue, all tool states, audit
-- ---------------------------------------------------------------------------

select set_config('request.jwt.claims', json_build_object('sub', '33333333-3333-4333-8333-333333333333', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
set local role authenticated;

select is(
  (select count(*)::int from public.tool_requests),
  1,
  'reviewer sees the workspace request queue'
);
select is(
  (select count(*)::int from public.ai_tools),
  3,
  'reviewer sees approved, expired and revoked tools'
);
select ok(
  (select count(*) from public.audit_events) > 0,
  'reviewer can read audit events'
);

reset role;

-- ---------------------------------------------------------------------------
-- Cross-tenant update from Workspace A owner
-- ---------------------------------------------------------------------------

select set_config('request.jwt.claims', json_build_object('sub', '11111111-1111-4111-8111-111111111111', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
set local role authenticated;

select is(
  (
    with updated as (
      update public.workspaces
      set name = 'Hacked Workspace B'
      where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      returning 1
    )
    select count(*)::int from updated
  ),
  0,
  'cross-tenant workspace update affects no rows'
);

reset role;

-- ---------------------------------------------------------------------------
-- Admin cannot escalate to owner; owner can change a member role
-- ---------------------------------------------------------------------------

select set_config('request.jwt.claims', json_build_object('sub', '55555555-5555-4555-8555-555555555555', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
set local role authenticated;

select throws_ok(
  $$ update public.workspace_members
     set role = 'owner'
     where workspace_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
       and user_id = '55555555-5555-4555-8555-555555555555' $$,
  'P0001',
  'ONLY_OWNER_CAN_GRANT_OWNER',
  'admin cannot promote themselves to owner'
);
select throws_ok(
  $$ insert into public.workspace_members (workspace_id, user_id, role)
     values (
       'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
       '66666666-6666-4666-8666-666666666666',
       'owner'
     ) $$,
  'P0001',
  'ONLY_OWNER_CAN_GRANT_OWNER',
  'admin cannot grant the owner role'
);

reset role;

select set_config('request.jwt.claims', json_build_object('sub', '11111111-1111-4111-8111-111111111111', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
set local role authenticated;

select lives_ok(
  $$ update public.workspace_members
     set role = 'admin'
     where workspace_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
       and user_id = '44444444-4444-4444-8444-444444444444' $$,
  'owner can change a non-owner member role'
);

reset role;

-- ---------------------------------------------------------------------------
-- Anonymous public-link scope
-- ---------------------------------------------------------------------------

select set_config('request.jwt.claims', '{}', true);
select set_config('request.jwt.claim.sub', '', true);
set local role anon;

select throws_ok(
  $$ select count(*) from public.tool_requests $$,
  '42501',
  null,
  'anon cannot read requests'
);
select throws_ok(
  $$ select count(*) from public.workspaces $$,
  '42501',
  null,
  'anon cannot read workspaces'
);
select is(
  (
    public.submit_public_request(
      'valid-token-0123456789abcdef0123456789abcdef',
      jsonb_build_object(
        'toolName', 'Figma AI',
        'vendor', 'Figma',
        'website', 'https://figma.com',
        'intendedUse', 'Generate layout variations from internal wireframes.',
        'businessPurpose', 'Speed up early design exploration.',
        'dataClasses', jsonb_build_array('internal'),
        'integrations', jsonb_build_array(),
        'accessMode', 'read',
        'externalSharing', false,
        'accountType', 'unknown',
        'vendorTerms', 'unknown',
        'ownerName', '',
        'budgetKnown', false,
        'budgetMonthly', null,
        'requesterName', 'Jonas Weber',
        'requesterEmail', 'jonas@northwind.example',
        'department', 'Design'
      )
    ) ->> 'ok'
  )::boolean,
  true,
  'anon can submit one minimal request with a valid link'
);
select throws_ok(
  $$ select public.submit_public_request(
       'valid-token-0123456789abcdef0123456789abcdef',
       jsonb_build_object(
         'toolName', 'Figma AI',
         'vendor', 'Figma',
         'intendedUse', 'Generate layout variations from internal wireframes.',
         'businessPurpose', 'Speed up early design exploration.',
         'dataClasses', jsonb_build_array('internal'),
         'requesterName', 'Jonas Weber',
         'requesterEmail', 'jonas@northwind.example'
       )
     ) $$,
  'P0001',
  'LINK_RATE_LIMITED',
  'per-link rate limit blocks repeated submissions'
);
select throws_ok(
  $$ select public.submit_public_request('invalid-token-0123456789abcdef0123456789ab', '{}'::jsonb) $$,
  'P0001',
  'INVALID_LINK',
  'unknown token is rejected'
);
select throws_ok(
  $$ select public.submit_public_request('expired-token-0123456789abcdef0123456789ab', '{}'::jsonb) $$,
  'P0001',
  'LINK_EXPIRED',
  'expired token is rejected'
);
select throws_ok(
  $$ select public.submit_public_request('revoked-token-0123456789abcdef0123456789ab', '{}'::jsonb) $$,
  'P0001',
  'LINK_REVOKED',
  'revoked token is rejected'
);
select throws_ok(
  $$ select public.submit_public_request(
       'valid-token-0123456789abcdef0123456789abcdef',
       '{"password":"hunter2"}'::jsonb
     ) $$,
  'P0001',
  'FORBIDDEN_FIELD',
  'secret-shaped fields are rejected'
);
select throws_ok(
  $$ select count(*) from public.tool_requests $$,
  '42501',
  null,
  'anon still cannot read requests after submitting'
);

reset role;

-- ---------------------------------------------------------------------------
-- Post-submit checks as the migration role
-- ---------------------------------------------------------------------------

select is(
  (select request_count from public.request_links where label = 'Valid link'),
  1,
  'valid link request count incremented once'
);
select is(
  (
    select count(*)::int from public.tool_requests
    where requester_id is null
      and request_link_id is not null
  ),
  1,
  'public request has no auth user and is tied to the link'
);
select ok(
  (
    select count(*) from public.audit_events
    where entity_type = 'tool_request' and event_type = 'request.created'
  ) >= 2,
  'request creation is recorded in the audit trail'
);

select * from finish();

rollback;
