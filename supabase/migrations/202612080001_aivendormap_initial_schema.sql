-- AIVendorMap initial workspace schema.
-- Apply only to a dedicated Supabase project after connecting and reviewing this migration.
-- This migration is not applied to the existing Appwrite / AI Council project.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  owner_id uuid not null references auth.users(id) on delete restrict,
  default_review_days integer not null default 90 check (default_review_days between 7 and 365),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','reviewer','member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table if not exists public.ai_tools (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  request_id uuid,
  vendor_name text not null check (length(trim(vendor_name)) between 1 and 120),
  product_name text not null check (length(trim(product_name)) between 1 and 120),
  plan_tier text,
  website text,
  business_owner text not null,
  approved_use text not null,
  allowed_data_classes text[] not null default '{}',
  prohibited_data_classes text[] not null default '{restricted}',
  monthly_cost numeric(12,2) check (monthly_cost is null or monthly_cost >= 0),
  currency char(3) not null default 'USD',
  status text not null default 'approved' check (status in ('approved','approved_with_conditions','revoked','expired')),
  approval_conditions text,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz not null default now(),
  review_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tool_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  requester_id uuid references auth.users(id) on delete set null,
  vendor_name text not null check (length(trim(vendor_name)) between 1 and 120),
  product_name text not null check (length(trim(product_name)) between 1 and 120),
  plan_tier text,
  website text,
  business_purpose text not null check (length(trim(business_purpose)) between 8 and 2000),
  business_owner text,
  expected_data_classes text[] not null check (cardinality(expected_data_classes) > 0),
  connectors text[] not null default '{}',
  autonomous_actions boolean not null default false,
  external_sharing boolean not null default false,
  account_type text not null default 'unknown' check (account_type in ('managed','personal','unknown')),
  vendor_terms_reviewed boolean not null default false,
  monthly_cost numeric(12,2) check (monthly_cost is null or monthly_cost >= 0),
  currency char(3) not null default 'USD',
  status text not null default 'pending' check (status in ('pending','more_info','approved','approved_with_conditions','rejected','revoked','expired')),
  decision_reason text,
  approval_conditions text,
  approved_data_classes text[] not null default '{}',
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  approval_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status not in ('approved','approved_with_conditions','rejected','revoked') or (decision_reason is not null and decided_by is not null and decided_at is not null)),
  check (status <> 'approved_with_conditions' or length(trim(coalesce(approval_conditions,''))) > 0)
);

alter table public.ai_tools
  add constraint ai_tools_request_id_fkey
  foreign key (request_id) references public.tool_requests(id) on delete set null;

create table if not exists public.policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  version integer not null default 1 check (version > 0),
  policy_json jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.audit_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.request_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  token_hash text not null unique check (length(token_hash) = 64),
  label text not null default 'Employee request link',
  expires_at timestamptz not null,
  revoked_at timestamptz,
  max_requests integer not null default 20 check (max_requests between 1 and 1000),
  request_count integer not null default 0 check (request_count >= 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists workspace_members_user_idx on public.workspace_members(user_id);
create index if not exists ai_tools_workspace_status_idx on public.ai_tools(workspace_id,status);
create index if not exists tool_requests_workspace_status_created_idx on public.tool_requests(workspace_id,status,created_at desc);
create index if not exists audit_events_workspace_created_idx on public.audit_events(workspace_id,created_at desc);
create index if not exists request_links_workspace_idx on public.request_links(workspace_id,expires_at);

create or replace function app_private.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.user_id = auth.uid()
  );
$$;

create or replace function app_private.has_workspace_role(p_workspace_id uuid, p_roles text[])
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id
      and m.user_id = auth.uid()
      and m.role = any(p_roles)
  );
$$;

create or replace function app_private.add_workspace_owner()
returns trigger
language plpgsql security definer
set search_path = public, auth
as $$
begin
  insert into public.workspace_members(workspace_id,user_id,role)
  values (new.id,new.owner_id,'owner');
  return new;
end;
$$;

drop trigger if exists workspace_owner_membership on public.workspaces;
create trigger workspace_owner_membership
after insert on public.workspaces
for each row execute function app_private.add_workspace_owner();

create or replace function app_private.record_request_audit()
returns trigger
language plpgsql security definer
set search_path = public, auth
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_events(workspace_id,actor_id,event_type,entity_type,entity_id,details)
    values (new.workspace_id,auth.uid(),'request.created','tool_request',new.id,
      jsonb_build_object('vendor',new.vendor_name,'product',new.product_name,'status',new.status));
    return new;
  end if;
  if old.status is distinct from new.status
     or old.decision_reason is distinct from new.decision_reason
     or old.approval_conditions is distinct from new.approval_conditions then
    insert into public.audit_events(workspace_id,actor_id,event_type,entity_type,entity_id,details)
    values (new.workspace_id,auth.uid(),'request.decision_changed','tool_request',new.id,
      jsonb_build_object('from_status',old.status,'to_status',new.status,
                         'reason',new.decision_reason,'conditions',new.approval_conditions));
  end if;
  return new;
end;
$$;

drop trigger if exists tool_request_audit on public.tool_requests;
create trigger tool_request_audit
after insert or update on public.tool_requests
for each row execute function app_private.record_request_audit();

create or replace function app_private.record_policy_audit()
returns trigger
language plpgsql security definer
set search_path = public, auth
as $$
begin
  insert into public.audit_events(workspace_id,actor_id,event_type,entity_type,entity_id,details)
  values (new.workspace_id,auth.uid(),'policy.updated','policy',new.id,
    jsonb_build_object('version',new.version));
  return new;
end;
$$;

drop trigger if exists policy_audit on public.policies;
create trigger policy_audit
after insert or update on public.policies
for each row execute function app_private.record_policy_audit();

grant usage on schema app_private to authenticated;
grant execute on function app_private.is_workspace_member(uuid) to authenticated;
grant execute on function app_private.has_workspace_role(uuid,text[]) to authenticated;

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.ai_tools enable row level security;
alter table public.tool_requests enable row level security;
alter table public.policies enable row level security;
alter table public.audit_events enable row level security;
alter table public.request_links enable row level security;

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member on public.workspaces
for select to authenticated using (app_private.is_workspace_member(id));
drop policy if exists workspaces_insert_owner on public.workspaces;
create policy workspaces_insert_owner on public.workspaces
for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists workspaces_update_admin on public.workspaces;
create policy workspaces_update_admin on public.workspaces
for update to authenticated using (app_private.has_workspace_role(id,array['owner','admin']))
with check (app_private.has_workspace_role(id,array['owner','admin']));
drop policy if exists workspaces_delete_owner on public.workspaces;
create policy workspaces_delete_owner on public.workspaces
for delete to authenticated using (app_private.has_workspace_role(id,array['owner']));

drop policy if exists members_select_member on public.workspace_members;
create policy members_select_member on public.workspace_members
for select to authenticated using (app_private.is_workspace_member(workspace_id));
drop policy if exists members_manage_admin on public.workspace_members;
create policy members_manage_admin on public.workspace_members
for all to authenticated
using (app_private.has_workspace_role(workspace_id,array['owner','admin']))
with check (app_private.has_workspace_role(workspace_id,array['owner','admin']));

drop policy if exists ai_tools_select_member on public.ai_tools;
create policy ai_tools_select_member on public.ai_tools
for select to authenticated using (app_private.is_workspace_member(workspace_id));
drop policy if exists ai_tools_insert_reviewer on public.ai_tools;
create policy ai_tools_insert_reviewer on public.ai_tools
for insert to authenticated with check (app_private.has_workspace_role(workspace_id,array['owner','admin','reviewer']));
drop policy if exists ai_tools_update_reviewer on public.ai_tools;
create policy ai_tools_update_reviewer on public.ai_tools
for update to authenticated
using (app_private.has_workspace_role(workspace_id,array['owner','admin','reviewer']))
with check (app_private.has_workspace_role(workspace_id,array['owner','admin','reviewer']));
drop policy if exists ai_tools_delete_admin on public.ai_tools;
create policy ai_tools_delete_admin on public.ai_tools
for delete to authenticated using (app_private.has_workspace_role(workspace_id,array['owner','admin']));

drop policy if exists requests_select_member on public.tool_requests;
create policy requests_select_member on public.tool_requests
for select to authenticated using (app_private.is_workspace_member(workspace_id));
drop policy if exists requests_insert_member on public.tool_requests;
create policy requests_insert_member on public.tool_requests
for insert to authenticated with check (requester_id = auth.uid() and app_private.is_workspace_member(workspace_id));
drop policy if exists requests_update_reviewer on public.tool_requests;
create policy requests_update_reviewer on public.tool_requests
for update to authenticated
using (app_private.has_workspace_role(workspace_id,array['owner','admin','reviewer']))
with check (app_private.has_workspace_role(workspace_id,array['owner','admin','reviewer']));
drop policy if exists requests_delete_admin on public.tool_requests;
create policy requests_delete_admin on public.tool_requests
for delete to authenticated using (app_private.has_workspace_role(workspace_id,array['owner','admin']));

drop policy if exists policies_select_member on public.policies;
create policy policies_select_member on public.policies
for select to authenticated using (app_private.is_workspace_member(workspace_id));
drop policy if exists policies_manage_admin on public.policies;
create policy policies_manage_admin on public.policies
for all to authenticated
using (app_private.has_workspace_role(workspace_id,array['owner','admin']))
with check (app_private.has_workspace_role(workspace_id,array['owner','admin']));

drop policy if exists audit_select_member on public.audit_events;
create policy audit_select_member on public.audit_events
for select to authenticated using (app_private.is_workspace_member(workspace_id));
-- Intentionally no authenticated UPDATE or DELETE policy for audit_events.
-- Public/anonymous users receive no table privileges or policies.

drop policy if exists links_select_admin on public.request_links;
create policy links_select_admin on public.request_links
for select to authenticated using (app_private.has_workspace_role(workspace_id,array['owner','admin']));
drop policy if exists links_manage_admin on public.request_links;
create policy links_manage_admin on public.request_links
for all to authenticated
using (app_private.has_workspace_role(workspace_id,array['owner','admin']))
with check (app_private.has_workspace_role(workspace_id,array['owner','admin']));

revoke all on public.workspaces, public.workspace_members, public.ai_tools,
  public.tool_requests, public.policies, public.audit_events, public.request_links from anon;
grant select, insert, update, delete on public.workspaces, public.workspace_members,
  public.ai_tools, public.tool_requests, public.policies, public.request_links to authenticated;
grant select on public.audit_events to authenticated;
grant usage, select on sequence public.audit_events_id_seq to authenticated;

-- Secure public employee request links are intentionally not exposed by this migration.
-- Add a server-side Edge Function only after a dedicated Supabase project is connected.
-- It must validate a one-time/rate-limited token hash, insert one minimal request, and
-- never permit anonymous reads of workspaces, policies, requests, membership or audit data.
