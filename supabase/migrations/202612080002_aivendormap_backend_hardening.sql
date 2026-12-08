-- AIVendorMap backend hardening and secure public request-link path.
--
-- This is a follow-up to 202612080001_aivendormap_initial_schema.sql (PR #58).
-- It corrects tenant-isolation gaps, tightens grants, adds audited decision
-- RPCs, and adds the only anonymous entry point: submit_public_request.
--
-- Scaffolding only. Do not apply to a remote project without a dedicated
-- Supabase project, a reviewed migration plan, and two-workspace RLS tests.

begin;

-- ---------------------------------------------------------------------------
-- 1. Schema additions required by the secure request-link and decision flows
-- ---------------------------------------------------------------------------

alter table public.tool_requests
  add column if not exists requester_name text,
  add column if not exists requester_email text,
  add column if not exists department text,
  add column if not exists intended_use text,
  add column if not exists access_mode text not null default 'read',
  add column if not exists vendor_terms_clarity text not null default 'unknown',
  add column if not exists approved_use text,
  add column if not exists request_link_id uuid references public.request_links(id) on delete set null,
  add column if not exists revoked_at timestamptz,
  add column if not exists revoked_by uuid references auth.users(id) on delete set null,
  add column if not exists revocation_reason text;

alter table public.tool_requests
  drop constraint if exists tool_requests_access_mode_check,
  add constraint tool_requests_access_mode_check
    check (access_mode in ('read','read_write','autonomous_agent')),
  drop constraint if exists tool_requests_terms_clarity_check,
  add constraint tool_requests_terms_clarity_check
    check (vendor_terms_clarity in ('clear','unclear','unknown')),
  drop constraint if exists tool_requests_requester_name_check,
  add constraint tool_requests_requester_name_check
    check (requester_name is null or length(trim(requester_name)) between 2 and 120),
  drop constraint if exists tool_requests_requester_email_check,
  add constraint tool_requests_requester_email_check
    check (requester_email is null or requester_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  drop constraint if exists tool_requests_department_check,
  add constraint tool_requests_department_check
    check (department is null or length(trim(department)) <= 120),
  drop constraint if exists tool_requests_intended_use_check,
  add constraint tool_requests_intended_use_check
    check (intended_use is null or length(trim(intended_use)) between 10 and 2000);

alter table public.request_links
  add column if not exists token_prefix text,
  add column if not exists rate_limit_window_start timestamptz not null default now(),
  add column if not exists rate_limit_count integer not null default 0,
  add column if not exists rate_limit_max integer not null default 5,
  add column if not exists rate_limit_window_seconds integer not null default 3600,
  add column if not exists last_used_at timestamptz;

alter table public.request_links
  drop constraint if exists request_links_token_hash_format,
  add constraint request_links_token_hash_format
    check (token_hash ~ '^[0-9a-f]{64}$'),
  drop constraint if exists request_links_rate_limit_count_check,
  add constraint request_links_rate_limit_count_check
    check (rate_limit_count >= 0),
  drop constraint if exists request_links_rate_limit_max_check,
  add constraint request_links_rate_limit_max_check
    check (rate_limit_max between 1 and 100),
  drop constraint if exists request_links_rate_limit_window_check,
  add constraint request_links_rate_limit_window_check
    check (rate_limit_window_seconds between 60 and 86400);

alter table public.ai_tools
  add column if not exists revoked_at timestamptz,
  add column if not exists revoked_by uuid references auth.users(id) on delete set null,
  add column if not exists revocation_reason text;

create unique index if not exists ai_tools_workspace_request_unique
  on public.ai_tools(workspace_id, request_id)
  where request_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Private helpers (never granted to anon)
-- ---------------------------------------------------------------------------

create or replace function app_private.sha256_hex(p_value text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select encode(extensions.digest(coalesce(p_value, ''), 'sha256'), 'hex');
$$;

-- Fixed-length SHA-256 digests are compared byte-by-byte without an early
-- exit. Length differences are rejected before the loop, which is safe here
-- because every stored and supplied value is a 64-character hash.
create or replace function app_private.constant_time_equal(p_a text, p_b text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  a bytea := convert_to(coalesce(p_a, ''), 'UTF8');
  b bytea := convert_to(coalesce(p_b, ''), 'UTF8');
  diff integer := 0;
  i integer;
begin
  if octet_length(a) <> octet_length(b) then
    return false;
  end if;
  if octet_length(a) = 0 then
    return false;
  end if;
  for i in 0..octet_length(a) - 1 loop
    diff := diff | (get_byte(a, i) # get_byte(b, i));
  end loop;
  return diff = 0;
end;
$$;

create or replace function app_private.current_workspace_role(p_workspace_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.workspace_members m
  where m.workspace_id = p_workspace_id
    and m.user_id = auth.uid()
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 3. Integrity and audit triggers
-- ---------------------------------------------------------------------------

create or replace function app_private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function app_private.enforce_workspace_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.id <> old.id then
      raise exception 'WORKSPACE_ID_IMMUTABLE';
    end if;
    if new.owner_id <> old.owner_id then
      raise exception 'OWNER_TRANSFER_NOT_SUPPORTED';
    end if;
    if new.created_at <> old.created_at then
      raise exception 'CREATED_AT_IMMUTABLE';
    end if;
  end if;
  return new;
end;
$$;

create or replace function app_private.enforce_member_escalation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_role text;
  workspace_owner uuid;
  target_workspace uuid;
  owner_count integer;
begin
  -- Service-role and migration writes have no JWT. Anonymous users cannot
  -- reach this table because all table grants are revoked from anon.
  if auth.uid() is null then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    target_workspace := old.workspace_id;
  else
    target_workspace := new.workspace_id;
  end if;

  select w.owner_id into workspace_owner
  from public.workspaces w
  where w.id = target_workspace;

  actor_role := app_private.current_workspace_role(target_workspace);

  -- Bootstrap: the workspace creator becomes the first owner.
  if tg_op = 'INSERT'
     and actor_role is null
     and new.role = 'owner'
     and new.user_id = workspace_owner
     and auth.uid() = new.user_id then
    return new;
  end if;

  if actor_role is null then
    raise exception 'MEMBERSHIP_MANAGEMENT_DENIED';
  end if;

  if actor_role not in ('owner', 'admin') then
    raise exception 'MEMBERSHIP_MANAGEMENT_DENIED';
  end if;

  if tg_op = 'INSERT' then
    if new.role = 'owner' and actor_role <> 'owner' then
      raise exception 'ONLY_OWNER_CAN_GRANT_OWNER';
    end if;
  elsif tg_op = 'UPDATE' then
    if old.role = 'owner' and actor_role <> 'owner' then
      raise exception 'ONLY_OWNER_CAN_MODIFY_OWNER';
    end if;
    if new.role = 'owner' and actor_role <> 'owner' then
      raise exception 'ONLY_OWNER_CAN_GRANT_OWNER';
    end if;
    if old.role = 'owner' and new.role <> 'owner' then
      select count(*) into owner_count
      from public.workspace_members m
      where m.workspace_id = target_workspace and m.role = 'owner';
      if owner_count <= 1 then
        raise exception 'LAST_OWNER_CANNOT_BE_DEMOTED';
      end if;
    end if;
  elsif tg_op = 'DELETE' then
    if old.role = 'owner' and actor_role <> 'owner' then
      raise exception 'ONLY_OWNER_CAN_REMOVE_OWNER';
    end if;
    if old.role = 'owner' then
      select count(*) into owner_count
      from public.workspace_members m
      where m.workspace_id = target_workspace and m.role = 'owner';
      if owner_count <= 1 then
        raise exception 'LAST_OWNER_CANNOT_BE_REMOVED';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function app_private.enforce_request_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  status_changed boolean := true;
  decision_actor_changed boolean := false;
  is_public_submission boolean := coalesce(current_setting('aivendormap.public_request', true), '') = 'on';
begin
  if tg_op = 'UPDATE' then
    if new.workspace_id <> old.workspace_id then
      raise exception 'REQUEST_WORKSPACE_IMMUTABLE';
    end if;
    if new.requester_id is distinct from old.requester_id and old.requester_id is not null then
      raise exception 'REQUESTER_IMMUTABLE';
    end if;
    status_changed := new.status is distinct from old.status;
    decision_actor_changed := new.decided_by is distinct from old.decided_by;
  end if;

  if tg_op = 'INSERT' and is_public_submission then
    if new.requester_id is not null then
      raise exception 'PUBLIC_REQUEST_MUST_NOT_HAVE_USER';
    end if;
  elsif tg_op = 'INSERT' and actor is not null then
    new.requester_id := actor;
    actor_role := app_private.current_workspace_role(new.workspace_id);
    if actor_role is null then
      raise exception 'NOT_A_WORKSPACE_MEMBER';
    end if;
  end if;

  if new.status in ('approved', 'approved_with_conditions') then
    if tg_op = 'INSERT' or decision_actor_changed then
      if new.decided_by is null then
        if actor is null then
          raise exception 'DECISION_ACTOR_REQUIRED';
        end if;
        new.decided_by := actor;
      elsif actor is not null and new.decided_by <> actor then
        raise exception 'DECISION_ACTOR_MISMATCH';
      end if;
    end if;
    if cardinality(new.approved_data_classes) = 0 then
      raise exception 'APPROVED_DATA_CLASSES_REQUIRED';
    end if;
    if not (new.approved_data_classes <@ new.expected_data_classes) then
      raise exception 'APPROVED_DATA_CLASSES_NOT_SUBSET';
    end if;
    if new.approval_expires_at is null then
      raise exception 'APPROVAL_EXPIRY_REQUIRED';
    end if;
    if status_changed and new.approval_expires_at <= now() then
      raise exception 'APPROVAL_EXPIRY_IN_PAST';
    end if;
    if new.status = 'approved_with_conditions'
       and length(trim(coalesce(new.approval_conditions, ''))) = 0 then
      raise exception 'CONDITIONS_REQUIRED';
    end if;
  end if;

  if new.status in ('rejected', 'revoked')
     and length(trim(coalesce(new.decision_reason, ''))) = 0 then
    raise exception 'DECISION_REASON_REQUIRED';
  end if;

  if tg_op = 'UPDATE' and status_changed and actor is not null then
    actor_role := app_private.current_workspace_role(new.workspace_id);
    if actor_role not in ('owner', 'admin', 'reviewer') then
      raise exception 'REVIEWER_ROLE_REQUIRED';
    end if;
  end if;

  return new;
end;
$$;

create or replace function app_private.enforce_tool_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  request_workspace uuid;
  status_changed boolean := true;
begin
  if tg_op = 'UPDATE' then
    if new.workspace_id <> old.workspace_id then
      raise exception 'TOOL_WORKSPACE_IMMUTABLE';
    end if;
    status_changed := new.status is distinct from old.status;
  end if;

  if new.request_id is not null then
    select r.workspace_id into request_workspace
    from public.tool_requests r
    where r.id = new.request_id;
    if request_workspace is null then
      raise exception 'TOOL_REQUEST_NOT_FOUND';
    end if;
    if request_workspace <> new.workspace_id then
      raise exception 'TOOL_REQUEST_WORKSPACE_MISMATCH';
    end if;
  end if;

  if new.status in ('approved', 'approved_with_conditions') then
    if new.review_at is null then
      raise exception 'TOOL_REVIEW_AT_REQUIRED';
    end if;
    if new.allowed_data_classes && new.prohibited_data_classes then
      raise exception 'PROHIBITED_DATA_CLASS_INCLUDED';
    end if;
    if status_changed or tg_op = 'INSERT' then
      if new.approved_by is null then
        if actor is not null then
          new.approved_by := actor;
        end if;
      elsif actor is not null and new.approved_by <> actor then
        raise exception 'TOOL_APPROVER_MISMATCH';
      end if;
    end if;
  end if;

  return new;
end;
$$;

create or replace function app_private.add_workspace_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.policies (workspace_id, policy_json, updated_by)
  values (
    new.id,
    jsonb_build_object(
      'allowedDataClasses', jsonb_build_array('public', 'internal', 'confidential'),
      'requireOwner', true,
      'requireBusinessPurpose', true,
      'maxReviewDays', new.default_review_days,
      'bannedVendors', '[]'::jsonb
    ),
    new.owner_id
  )
  on conflict (workspace_id) do nothing;
  return new;
end;
$$;

create or replace function app_private.record_tool_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace uuid;
  target_id uuid;
  event_name text;
  target_status text;
  actor_id uuid := auth.uid();
begin
  if tg_op = 'DELETE' then
    target_workspace := old.workspace_id;
    target_id := old.id;
    target_status := old.status;
    event_name := 'tool.removed';
  elsif tg_op = 'INSERT' then
    target_workspace := new.workspace_id;
    target_id := new.id;
    target_status := new.status;
    event_name := 'tool.created';
  else
    target_workspace := new.workspace_id;
    target_id := new.id;
    target_status := new.status;
    event_name := case
      when old.status is distinct from new.status then 'tool.status_changed'
      else 'tool.updated'
    end;
  end if;

  insert into public.audit_events (workspace_id, actor_id, event_type, entity_type, entity_id, details)
  values (target_workspace, actor_id, event_name, 'ai_tool', target_id,
    jsonb_build_object('status', target_status));

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function app_private.record_member_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace uuid;
  target_user uuid;
  event_name text;
  target_role text;
  actor_id uuid := auth.uid();
begin
  if tg_op = 'DELETE' then
    target_workspace := old.workspace_id;
    target_user := old.user_id;
    target_role := old.role;
    event_name := 'member.removed';
  elsif tg_op = 'INSERT' then
    target_workspace := new.workspace_id;
    target_user := new.user_id;
    target_role := new.role;
    event_name := 'member.added';
  else
    target_workspace := new.workspace_id;
    target_user := new.user_id;
    target_role := new.role;
    event_name := case
      when old.role is distinct from new.role then 'member.role_changed'
      else 'member.updated'
    end;
  end if;

  insert into public.audit_events (workspace_id, actor_id, event_type, entity_type, entity_id, details)
  values (target_workspace, actor_id, event_name, 'member', target_user,
    jsonb_build_object('role', target_role));

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function app_private.record_link_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace uuid;
  target_id uuid;
  event_name text;
  target_label text;
  actor_id uuid := auth.uid();
begin
  if tg_op = 'DELETE' then
    target_workspace := old.workspace_id;
    target_id := old.id;
    target_label := old.label;
    event_name := 'link.removed';
  elsif tg_op = 'INSERT' then
    target_workspace := new.workspace_id;
    target_id := new.id;
    target_label := new.label;
    event_name := 'link.created';
  else
    target_workspace := new.workspace_id;
    target_id := new.id;
    target_label := new.label;
    event_name := case
      when old.revoked_at is null and new.revoked_at is not null then 'link.revoked'
      else 'link.updated'
    end;
  end if;

  -- Never write token_hash or token_prefix into the audit details.
  insert into public.audit_events (workspace_id, actor_id, event_type, entity_type, entity_id, details)
  values (target_workspace, actor_id, event_name, 'request_link', target_id,
    jsonb_build_object('label', target_label));

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists workspace_integrity on public.workspaces;
create trigger workspace_integrity
before update on public.workspaces
for each row execute function app_private.enforce_workspace_integrity();

drop trigger if exists workspace_updated_at on public.workspaces;
create trigger workspace_updated_at
before update on public.workspaces
for each row execute function app_private.set_updated_at();

drop trigger if exists workspace_default_policy on public.workspaces;
create trigger workspace_default_policy
after insert on public.workspaces
for each row execute function app_private.add_workspace_defaults();

drop trigger if exists member_escalation on public.workspace_members;
create trigger member_escalation
before insert or update or delete on public.workspace_members
for each row execute function app_private.enforce_member_escalation();

drop trigger if exists member_audit on public.workspace_members;
create trigger member_audit
after insert or update or delete on public.workspace_members
for each row execute function app_private.record_member_audit();

drop trigger if exists request_integrity on public.tool_requests;
create trigger request_integrity
before insert or update on public.tool_requests
for each row execute function app_private.enforce_request_integrity();

drop trigger if exists request_updated_at on public.tool_requests;
create trigger request_updated_at
before update on public.tool_requests
for each row execute function app_private.set_updated_at();

drop trigger if exists tool_integrity on public.ai_tools;
create trigger tool_integrity
before insert or update on public.ai_tools
for each row execute function app_private.enforce_tool_integrity();

drop trigger if exists tool_updated_at on public.ai_tools;
create trigger tool_updated_at
before update on public.ai_tools
for each row execute function app_private.set_updated_at();

drop trigger if exists tool_audit on public.ai_tools;
create trigger tool_audit
after insert or update or delete on public.ai_tools
for each row execute function app_private.record_tool_audit();

drop trigger if exists link_audit on public.request_links;
create trigger link_audit
after insert or update or delete on public.request_links
for each row execute function app_private.record_link_audit();

drop trigger if exists policy_updated_at on public.policies;
create trigger policy_updated_at
before update on public.policies
for each row execute function app_private.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Audited decision and approval-lifecycle RPCs
-- ---------------------------------------------------------------------------

create or replace function public.create_request_link(
  p_workspace_id uuid,
  p_label text default 'Employee request link',
  p_expires_in_days integer default 14,
  p_max_requests integer default 20,
  p_rate_limit_max integer default 5,
  p_rate_limit_window_seconds integer default 3600
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
  v_hash text;
  v_link public.request_links%rowtype;
  v_days integer := greatest(1, least(coalesce(p_expires_in_days, 14), 365));
  v_max integer := greatest(1, least(coalesce(p_max_requests, 20), 1000));
  v_rate_max integer := greatest(1, least(coalesce(p_rate_limit_max, 5), 100));
  v_rate_window integer := greatest(60, least(coalesce(p_rate_limit_window_seconds, 3600), 86400));
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not app_private.has_workspace_role(p_workspace_id, array['owner', 'admin']) then
    raise exception 'ADMIN_ROLE_REQUIRED';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash := app_private.sha256_hex(v_token);

  insert into public.request_links (
    workspace_id, token_hash, token_prefix, label, expires_at,
    max_requests, rate_limit_max, rate_limit_window_seconds, created_by
  ) values (
    p_workspace_id, v_hash, left(v_hash, 8),
    coalesce(nullif(trim(p_label), ''), 'Employee request link'),
    now() + make_interval(days => v_days),
    v_max, v_rate_max, v_rate_window, auth.uid()
  )
  returning * into v_link;

  return jsonb_build_object(
    'token', v_token,
    'link', jsonb_build_object(
      'id', v_link.id,
      'workspaceId', v_link.workspace_id,
      'label', v_link.label,
      'tokenPrefix', v_link.token_prefix,
      'expiresAt', v_link.expires_at,
      'revokedAt', v_link.revoked_at,
      'maxRequests', v_link.max_requests,
      'requestCount', v_link.request_count
    )
  );
end;
$$;

create or replace function public.revoke_request_link(
  p_workspace_id uuid,
  p_link_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not app_private.has_workspace_role(p_workspace_id, array['owner', 'admin']) then
    raise exception 'ADMIN_ROLE_REQUIRED';
  end if;

  update public.request_links
    set revoked_at = now()
    where id = p_link_id
      and workspace_id = p_workspace_id
      and revoked_at is null;

  if not found then
    raise exception 'LINK_NOT_FOUND_OR_ALREADY_REVOKED';
  end if;
end;
$$;

create or replace function public.decide_request(
  p_request_id uuid,
  p_kind text,
  p_reason text,
  p_conditions text default '',
  p_allowed_data_classes text[] default '{}',
  p_allowed_use_cases text default '',
  p_review_due_days integer default 90
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.tool_requests%rowtype;
  v_actor uuid := auth.uid();
  v_role text;
  v_status text;
  v_expires timestamptz;
  v_days integer := greatest(1, least(coalesce(p_review_due_days, 90), 365));
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if p_kind not in ('approve', 'approve_with_conditions', 'request_more_info', 'reject') then
    raise exception 'INVALID_DECISION';
  end if;

  select * into v_request
  from public.tool_requests
  where id = p_request_id
  for update;

  if v_request.id is null then
    raise exception 'REQUEST_NOT_FOUND';
  end if;

  v_role := app_private.current_workspace_role(v_request.workspace_id);
  if v_role not in ('owner', 'admin', 'reviewer') then
    raise exception 'REVIEWER_ROLE_REQUIRED';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'DECISION_REASON_REQUIRED';
  end if;

  v_status := case p_kind
    when 'approve' then 'approved'
    when 'approve_with_conditions' then 'approved_with_conditions'
    when 'request_more_info' then 'more_info'
    when 'reject' then 'rejected'
  end;

  if v_request.status not in ('pending', 'more_info', 'approved', 'approved_with_conditions') then
    raise exception 'INVALID_STATE_TRANSITION';
  end if;
  if v_request.status in ('approved', 'approved_with_conditions')
     and v_status not in ('approved', 'approved_with_conditions') then
    raise exception 'USE_REVOKE_APPROVAL';
  end if;

  if v_status in ('approved', 'approved_with_conditions') then
    if p_kind = 'approve_with_conditions'
       and length(trim(coalesce(p_conditions, ''))) = 0 then
      raise exception 'CONDITIONS_REQUIRED';
    end if;
    if cardinality(p_allowed_data_classes) = 0 then
      raise exception 'APPROVED_DATA_CLASSES_REQUIRED';
    end if;
    if exists (
      select 1 from unnest(p_allowed_data_classes) as dc
      where dc not in ('public', 'internal', 'confidential', 'restricted')
    ) then
      raise exception 'INVALID_DATA_CLASS';
    end if;
    if not (p_allowed_data_classes <@ v_request.expected_data_classes) then
      raise exception 'APPROVED_DATA_CLASSES_NOT_SUBSET';
    end if;
    v_expires := now() + make_interval(days => v_days);
  end if;

  update public.tool_requests
    set status = v_status,
        decision_reason = trim(p_reason),
        approval_conditions = case
          when v_status = 'approved_with_conditions' then trim(p_conditions)
          else null
        end,
        approved_data_classes = case
          when v_status in ('approved', 'approved_with_conditions') then p_allowed_data_classes
          else '{}'
        end,
        approved_use = case
          when v_status in ('approved', 'approved_with_conditions') then nullif(trim(p_allowed_use_cases), '')
          else null
        end,
        decided_by = v_actor,
        decided_at = now(),
        approval_expires_at = v_expires,
        revoked_at = null,
        revoked_by = null,
        revocation_reason = null,
        updated_at = now()
    where id = p_request_id
    returning * into v_request;

  if v_status in ('approved', 'approved_with_conditions') then
    insert into public.ai_tools (
      workspace_id, request_id, vendor_name, product_name, plan_tier, website,
      business_owner, approved_use, allowed_data_classes, prohibited_data_classes,
      monthly_cost, currency, status, approval_conditions, approved_by, approved_at, review_at
    ) values (
      v_request.workspace_id, v_request.id, v_request.vendor_name, v_request.product_name,
      v_request.plan_tier, v_request.website,
      coalesce(nullif(v_request.business_owner, ''), 'Unassigned'),
      coalesce(nullif(v_request.approved_use, ''), v_request.business_purpose),
      v_request.approved_data_classes, '{restricted}', v_request.monthly_cost, v_request.currency,
      v_status, v_request.approval_conditions, v_actor, now(), v_request.approval_expires_at
    )
    on conflict (workspace_id, request_id) where request_id is not null
    do update set
      vendor_name = excluded.vendor_name,
      product_name = excluded.product_name,
      plan_tier = excluded.plan_tier,
      website = excluded.website,
      business_owner = excluded.business_owner,
      approved_use = excluded.approved_use,
      allowed_data_classes = excluded.allowed_data_classes,
      prohibited_data_classes = excluded.prohibited_data_classes,
      monthly_cost = excluded.monthly_cost,
      currency = excluded.currency,
      status = excluded.status,
      approval_conditions = excluded.approval_conditions,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at,
      review_at = excluded.review_at,
      revoked_at = null,
      revoked_by = null,
      revocation_reason = null,
      updated_at = now();
  else
    update public.ai_tools
      set status = 'revoked',
          revoked_at = now(),
          revoked_by = v_actor,
          revocation_reason = trim(p_reason),
          updated_at = now()
      where workspace_id = v_request.workspace_id
        and request_id = v_request.id;
  end if;

  return to_jsonb(v_request);
end;
$$;

create or replace function public.revoke_approval(
  p_request_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.tool_requests%rowtype;
  v_actor uuid := auth.uid();
  v_role text;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'REVOCATION_REASON_REQUIRED';
  end if;

  select * into v_request
  from public.tool_requests
  where id = p_request_id
  for update;

  if v_request.id is null then
    raise exception 'REQUEST_NOT_FOUND';
  end if;

  v_role := app_private.current_workspace_role(v_request.workspace_id);
  if v_role not in ('owner', 'admin', 'reviewer') then
    raise exception 'REVIEWER_ROLE_REQUIRED';
  end if;
  if v_request.status not in ('approved', 'approved_with_conditions') then
    raise exception 'NOT_APPROVED';
  end if;

  update public.tool_requests
    set status = 'revoked',
        revoked_at = now(),
        revoked_by = v_actor,
        revocation_reason = trim(p_reason),
        decision_reason = coalesce(decision_reason, trim(p_reason)),
        updated_at = now()
    where id = p_request_id
    returning * into v_request;

  update public.ai_tools
    set status = 'revoked',
        revoked_at = now(),
        revoked_by = v_actor,
        revocation_reason = trim(p_reason),
        updated_at = now()
    where workspace_id = v_request.workspace_id
      and request_id = v_request.id;

  return to_jsonb(v_request);
end;
$$;

create or replace function public.expire_due_approvals()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.tool_requests
    set status = 'expired',
        updated_at = now()
    where status in ('approved', 'approved_with_conditions')
      and approval_expires_at is not null
      and approval_expires_at <= now();
  get diagnostics v_count = row_count;

  update public.ai_tools
    set status = 'expired',
        updated_at = now()
    where status in ('approved', 'approved_with_conditions')
      and review_at is not null
      and review_at <= now();

  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The only anonymous entry point: submit one minimal request per token
-- ---------------------------------------------------------------------------

create or replace function public.submit_public_request(
  p_token text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
  v_link public.request_links%rowtype;
  v_tool text;
  v_vendor text;
  v_intended_use text;
  v_purpose text;
  v_website text;
  v_owner text;
  v_name text;
  v_email text;
  v_department text;
  v_access text;
  v_account text;
  v_terms text;
  v_data text[];
  v_connectors text[];
  v_budget numeric;
  v_request_id uuid;
  v_window_start timestamptz;
  v_rate_count integer;
begin
  if p_token is null or length(p_token) < 32 or length(p_token) > 128 then
    raise exception 'INVALID_LINK';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'INVALID_PAYLOAD';
  end if;
  if p_payload ?| array['password', 'api_key', 'apikey', 'secret', 'token', 'card', 'cvv', 'ssn', 'private_key'] then
    raise exception 'FORBIDDEN_FIELD';
  end if;

  v_hash := app_private.sha256_hex(p_token);

  select * into v_link
  from public.request_links l
  where app_private.constant_time_equal(l.token_hash, v_hash)
  limit 1
  for update;

  if v_link.id is null then
    raise exception 'INVALID_LINK';
  end if;
  if v_link.revoked_at is not null then
    raise exception 'LINK_REVOKED';
  end if;
  if v_link.expires_at <= now() then
    raise exception 'LINK_EXPIRED';
  end if;
  if v_link.request_count >= v_link.max_requests then
    raise exception 'LINK_EXHAUSTED';
  end if;

  v_window_start := v_link.rate_limit_window_start;
  v_rate_count := v_link.rate_limit_count;
  if v_window_start is null
     or v_window_start + make_interval(secs => v_link.rate_limit_window_seconds) <= now() then
    v_window_start := now();
    v_rate_count := 0;
  end if;
  if v_rate_count >= v_link.rate_limit_max then
    raise exception 'LINK_RATE_LIMITED';
  end if;

  v_tool := left(trim(coalesce(p_payload ->> 'toolName', '')), 120);
  v_vendor := left(trim(coalesce(p_payload ->> 'vendor', '')), 120);
  v_intended_use := left(trim(coalesce(p_payload ->> 'intendedUse', '')), 2000);
  v_purpose := left(trim(coalesce(p_payload ->> 'businessPurpose', '')), 2000);
  v_website := left(trim(coalesce(p_payload ->> 'website', '')), 200);
  v_owner := left(trim(coalesce(p_payload ->> 'ownerName', '')), 120);
  v_name := left(trim(coalesce(p_payload ->> 'requesterName', '')), 120);
  v_email := lower(left(trim(coalesce(p_payload ->> 'requesterEmail', '')), 254));
  v_department := left(trim(coalesce(p_payload ->> 'department', '')), 120);
  v_access := coalesce(p_payload ->> 'accessMode', 'read');
  v_account := coalesce(p_payload ->> 'accountType', 'unknown');
  v_terms := coalesce(p_payload ->> 'vendorTerms', 'unknown');

  if length(v_tool) < 2 then
    raise exception 'INVALID_TOOL';
  end if;
  if length(v_vendor) < 2 then
    raise exception 'INVALID_VENDOR';
  end if;
  if length(v_intended_use) < 10 then
    raise exception 'INVALID_USE';
  end if;
  if length(v_purpose) < 8 then
    raise exception 'INVALID_PURPOSE';
  end if;
  if length(v_name) < 2 then
    raise exception 'INVALID_NAME';
  end if;
  if v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'INVALID_EMAIL';
  end if;
  if v_website <> '' and v_website !~* '^https://' then
    raise exception 'INVALID_WEBSITE';
  end if;
  if v_access not in ('read', 'read_write', 'autonomous_agent') then
    raise exception 'INVALID_ACCESS';
  end if;
  if v_account not in ('managed_business', 'free_personal', 'unknown') then
    raise exception 'INVALID_ACCOUNT';
  end if;
  if v_terms not in ('clear', 'unclear', 'unknown') then
    raise exception 'INVALID_TERMS';
  end if;

  if p_payload -> 'dataClasses' is null
     or jsonb_typeof(p_payload -> 'dataClasses') <> 'array' then
    raise exception 'INVALID_DATA_CLASSES';
  end if;
  if exists (
    select 1
    from jsonb_array_elements_text(p_payload -> 'dataClasses') as value
    where value not in ('public', 'internal', 'confidential', 'restricted')
  ) then
    raise exception 'INVALID_DATA_CLASSES';
  end if;
  select coalesce(array_agg(distinct value), '{}')
    into v_data
    from jsonb_array_elements_text(p_payload -> 'dataClasses') as value;
  if cardinality(v_data) = 0 then
    raise exception 'INVALID_DATA_CLASSES';
  end if;

  if p_payload -> 'integrations' is null then
    v_connectors := '{}';
  elsif jsonb_typeof(p_payload -> 'integrations') <> 'array' then
    raise exception 'INVALID_CONNECTORS';
  else
    if jsonb_array_length(p_payload -> 'integrations') > 10 then
      raise exception 'INVALID_CONNECTORS';
    end if;
    if exists (
      select 1
      from jsonb_array_elements_text(p_payload -> 'integrations') as value
      where length(trim(value)) < 1 or length(trim(value)) > 60
    ) then
      raise exception 'INVALID_CONNECTORS';
    end if;
    select coalesce(array_agg(left(trim(value), 60)), '{}')
      into v_connectors
      from jsonb_array_elements_text(p_payload -> 'integrations') as value;
  end if;

  v_budget := null;
  if p_payload ? 'budgetMonthly'
     and p_payload ->> 'budgetMonthly' ~ '^[0-9]+(\.[0-9]{1,2})?$' then
    v_budget := (p_payload ->> 'budgetMonthly')::numeric;
    if v_budget < 0 or v_budget > 1000000 then
      raise exception 'INVALID_BUDGET';
    end if;
  end if;

  perform set_config('aivendormap.public_request', 'on', true);

  insert into public.tool_requests (
    workspace_id, requester_id, requester_name, requester_email, department,
    vendor_name, product_name, website, intended_use, business_purpose, business_owner,
    expected_data_classes, connectors, autonomous_actions, external_sharing,
    account_type, vendor_terms_reviewed, monthly_cost, status,
    access_mode, vendor_terms_clarity, request_link_id
  ) values (
    v_link.workspace_id, null, v_name, v_email, nullif(v_department, ''),
    v_vendor, v_tool, nullif(v_website, ''), v_intended_use, v_purpose, nullif(v_owner, ''),
    v_data, v_connectors, v_access = 'autonomous_agent',
    coalesce((p_payload ->> 'externalSharing') ~* '^(true|t|1)$', false),
    case v_account
      when 'managed_business' then 'managed'
      when 'free_personal' then 'personal'
      else 'unknown'
    end,
    v_terms = 'clear', v_budget, 'pending',
    v_access, v_terms, v_link.id
  )
  returning id into v_request_id;

  perform set_config('aivendormap.public_request', 'off', true);

  update public.request_links
    set request_count = request_count + 1,
        rate_limit_count = v_rate_count + 1,
        rate_limit_window_start = v_window_start,
        last_used_at = now()
    where id = v_link.id;

  return jsonb_build_object('ok', true, 'requestId', v_request_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. RLS corrections
-- ---------------------------------------------------------------------------

-- Members see only their own requests. Reviewers and above see the queue.
drop policy if exists requests_select_member on public.tool_requests;
drop policy if exists requests_select_reviewer on public.tool_requests;
create policy requests_select_reviewer on public.tool_requests
for select to authenticated
using (app_private.has_workspace_role(workspace_id, array['owner', 'admin', 'reviewer']));
drop policy if exists requests_select_own on public.tool_requests;
create policy requests_select_own on public.tool_requests
for select to authenticated
using (requester_id = auth.uid());

-- Members only see active approved tools. Reviewers and above see all records.
drop policy if exists ai_tools_select_member on public.ai_tools;
drop policy if exists ai_tools_select_active_member on public.ai_tools;
create policy ai_tools_select_active_member on public.ai_tools
for select to authenticated
using (
  app_private.is_workspace_member(workspace_id)
  and status in ('approved', 'approved_with_conditions')
  and revoked_at is null
  and (review_at is null or review_at > now())
);
drop policy if exists ai_tools_select_reviewer on public.ai_tools;
create policy ai_tools_select_reviewer on public.ai_tools
for select to authenticated
using (app_private.has_workspace_role(workspace_id, array['owner', 'admin', 'reviewer']));

-- Members may read their own membership row. Reviewers and above see the team.
drop policy if exists members_select_member on public.workspace_members;
drop policy if exists members_select_self on public.workspace_members;
create policy members_select_self on public.workspace_members
for select to authenticated
using (user_id = auth.uid());
drop policy if exists members_select_reviewer on public.workspace_members;
create policy members_select_reviewer on public.workspace_members
for select to authenticated
using (app_private.has_workspace_role(workspace_id, array['owner', 'admin', 'reviewer']));

-- Audit history is reviewer-only.
drop policy if exists audit_select_member on public.audit_events;
drop policy if exists audit_select_reviewer on public.audit_events;
create policy audit_select_reviewer on public.audit_events
for select to authenticated
using (app_private.has_workspace_role(workspace_id, array['owner', 'admin', 'reviewer']));

-- Links are managed only through the audited RPCs.
drop policy if exists links_manage_admin on public.request_links;

-- ---------------------------------------------------------------------------
-- 7. Grants and function execution privileges
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon;
grant usage on schema public to anon, authenticated;

revoke all on public.workspaces, public.workspace_members, public.ai_tools,
  public.tool_requests, public.policies, public.audit_events, public.request_links
  from anon;

grant select, insert, update, delete on public.workspaces, public.workspace_members,
  public.ai_tools, public.tool_requests, public.policies to authenticated;
grant select on public.audit_events to authenticated;

-- Admins need link metadata, not the stored token hash.
revoke select on public.request_links from authenticated;
grant select (id, workspace_id, token_prefix, label, expires_at, revoked_at,
  max_requests, request_count, rate_limit_window_start, rate_limit_count,
  rate_limit_max, rate_limit_window_seconds, last_used_at, created_by, created_at)
  on public.request_links to authenticated;

-- Owner identity cannot be changed through the API; owner transfer is not
-- supported in this version.
revoke update on public.workspaces from authenticated;
grant update (name, default_review_days) on public.workspaces to authenticated;

-- Links are created and revoked only through SECURITY DEFINER RPCs.
revoke insert, update, delete on public.request_links from authenticated;

revoke usage on schema app_private from public;
grant usage on schema app_private to authenticated;

revoke all on all functions in schema app_private from public;
grant execute on function app_private.is_workspace_member(uuid) to authenticated;
grant execute on function app_private.has_workspace_role(uuid, text[]) to authenticated;

revoke all on function public.submit_public_request(text, jsonb) from public;
grant execute on function public.submit_public_request(text, jsonb) to anon, authenticated;

revoke all on function public.create_request_link(uuid, text, integer, integer, integer, integer) from public;
grant execute on function public.create_request_link(uuid, text, integer, integer, integer, integer) to authenticated;

revoke all on function public.revoke_request_link(uuid, uuid) from public;
grant execute on function public.revoke_request_link(uuid, uuid) to authenticated;

revoke all on function public.decide_request(uuid, text, text, text, text[], text, integer) from public;
grant execute on function public.decide_request(uuid, text, text, text, text[], text, integer) to authenticated;

revoke all on function public.revoke_approval(uuid, text) from public;
grant execute on function public.revoke_approval(uuid, text) to authenticated;

revoke all on function public.expire_due_approvals() from public;
grant execute on function public.expire_due_approvals() to service_role;

commit;
