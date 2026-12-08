-- MatchBrief Neon backend schema.
--
-- Idempotent: safe to run repeatedly. It only creates objects in the dedicated
-- `matchbrief` schema and never touches `neon_auth` or `public` tables.
--
-- Prerequisites (owner action, not performed by this file):
--   1. Neon Managed Auth is enabled on the branch and `auth.user_id()` exists.
--   2. The Data API is enabled for the branch and its JWKS URL points at Neon Auth.
--   3. The `authenticated` and `anon` roles exist (created below if missing).
--
-- Identity is always taken from `auth.user_id()` (the verified JWT `sub`).
-- Browser-supplied user ids are never trusted. Direct client writes are not
-- granted; all writes go through SECURITY DEFINER RPCs that re-check identity.
--
-- Row Level Security is enabled on every table. The migration owner (the role
-- that owns these functions) is the only role that can bypass RLS, which is
-- intentional and is why every definer function validates ownership itself.
-- Client roles receive no table-level write grants and default-deny policies.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'create role authenticated nologin';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'create role anon nologin';
  end if;
end
$$;

create schema if not exists matchbrief;
comment on schema matchbrief is 'MatchBrief business data. Isolated from neon_auth and public.';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists matchbrief.profiles (
  user_id text primary key check (length(user_id) between 1 and 128),
  role text not null default 'buyer' check (role in ('buyer', 'provider', 'both')),
  display_name text not null default '' check (length(display_name) <= 120),
  is_admin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists matchbrief.providers (
  id uuid primary key default gen_random_uuid(),
  owner_user_id text not null unique check (length(owner_user_id) between 1 and 128),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text not null check (length(name) between 2 and 120),
  tagline text not null default '' check (length(tagline) <= 160),
  description text not null default '' check (length(description) <= 3000),
  website text not null default '' check (website = '' or website ~ '^https://'),
  categories text[] not null default '{}' check (cardinality(categories) between 1 and 3),
  capabilities text[] not null default '{}' check (cardinality(capabilities) between 1 and 12),
  budget_bands text[] not null default '{}' check (cardinality(budget_bands) between 1 and 5),
  timelines text[] not null default '{}' check (cardinality(timelines) between 1 and 4),
  coverage text[] not null default '{}' check (cardinality(coverage) between 1 and 4),
  regions text[] not null default '{}' check (cardinality(regions) between 1 and 7),
  languages text[] not null default '{}' check (cardinality(languages) between 1 and 10),
  availability text not null check (availability in ('immediate', '2_4w', '1_3m', 'not_available')),
  team_size text not null check (team_size in ('solo', '2_10', '11_50', '51_200', '200_plus')),
  founded_year integer check (founded_year between 1900 and 2100),
  contact_email text not null check (position('@' in contact_email) > 1),
  contact_phone text not null default '' check (length(contact_phone) <= 20),
  verification_status text not null default 'pending' check (verification_status in ('pending', 'verified', 'suspended')),
  verified_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists matchbrief.buyer_requests (
  id uuid primary key default gen_random_uuid(),
  buyer_user_id text not null check (length(buyer_user_id) between 1 and 128),
  category text not null,
  capabilities text[] not null check (cardinality(capabilities) between 1 and 8),
  budget_band text not null,
  timeline text not null,
  coverage text not null,
  region text not null,
  language text not null,
  availability text not null check (availability in ('immediate', '2_4w', '1_3m', 'not_available')),
  project_title text not null check (length(project_title) between 4 and 120),
  project_summary text not null check (length(project_summary) between 30 and 2000),
  company_name text not null default '' check (length(company_name) <= 120),
  website text not null default '' check (website = '' or website ~ '^https://'),
  notes text not null default '' check (length(notes) <= 1000),
  status text not null default 'submitted' check (status in ('submitted', 'matched', 'closed', 'withdrawn')),
  consent_version text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists matchbrief.request_contacts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references matchbrief.buyer_requests(id) on delete cascade,
  buyer_user_id text not null check (length(buyer_user_id) between 1 and 128),
  contact_name text not null check (length(contact_name) between 2 and 80),
  contact_email text not null check (position('@' in contact_email) > 1),
  contact_phone text not null default '' check (length(contact_phone) <= 20),
  contact_role text not null default '' check (length(contact_role) <= 80),
  company_name text not null check (length(company_name) between 2 and 120),
  consent_version text not null,
  created_at timestamptz not null default now()
);

create table if not exists matchbrief.matches (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references matchbrief.buyer_requests(id) on delete cascade,
  buyer_user_id text not null check (length(buyer_user_id) between 1 and 128),
  provider_id uuid not null references matchbrief.providers(id) on delete cascade,
  provider_name text not null,
  provider_slug text not null,
  provider jsonb not null default '{}'::jsonb,
  score integer not null check (score between 0 and 100),
  breakdown jsonb not null default '{}'::jsonb,
  reasons jsonb not null default '[]'::jsonb,
  uncertainties jsonb not null default '[]'::jsonb,
  status text not null default 'suggested' check (status in ('suggested', 'intro_requested', 'approved', 'declined', 'expired')),
  created_at timestamptz not null default now(),
  unique (request_id, provider_id)
);

create table if not exists matchbrief.provider_opportunities (
  id uuid primary key default gen_random_uuid(),
  provider_user_id text not null check (length(provider_user_id) between 1 and 128),
  request_id uuid not null references matchbrief.buyer_requests(id) on delete cascade,
  match_id uuid not null unique references matchbrief.matches(id) on delete cascade,
  brief jsonb not null check (
    not (brief ? 'contactEmail') and not (brief ? 'contactName') and not (brief ? 'contactPhone')
    and not (brief ? 'buyerEmail') and not (brief ? 'buyerPhone') and not (brief ? 'buyerUserId')
    and not (brief ? 'companyName') and not (brief ? 'website') and not (brief ? 'notes')
  ),
  score integer not null check (score between 0 and 100),
  reasons jsonb not null default '[]'::jsonb,
  uncertainties jsonb not null default '[]'::jsonb,
  status text not null default 'new' check (status in ('new', 'intro_requested', 'approved', 'declined', 'expired')),
  created_at timestamptz not null default now()
);

update matchbrief.provider_opportunities
set brief = brief - 'projectTitle' - 'projectSummary'
where brief ? 'projectTitle' or brief ? 'projectSummary';

alter table matchbrief.provider_opportunities
  drop constraint if exists provider_opportunities_brief_anon_check;
alter table matchbrief.provider_opportunities
  add constraint provider_opportunities_brief_anon_check check (
    not (brief ? 'projectTitle') and not (brief ? 'projectSummary')
    and not (brief ? 'contactEmail') and not (brief ? 'contactName') and not (brief ? 'contactPhone')
    and not (brief ? 'buyerEmail') and not (brief ? 'buyerPhone') and not (brief ? 'buyerUserId')
    and not (brief ? 'companyName') and not (brief ? 'website') and not (brief ? 'notes')
  );

create table if not exists matchbrief.intro_requests (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references matchbrief.provider_opportunities(id) on delete cascade,
  request_id uuid not null references matchbrief.buyer_requests(id) on delete cascade,
  buyer_user_id text not null check (length(buyer_user_id) between 1 and 128),
  provider_user_id text not null check (length(provider_user_id) between 1 and 128),
  status text not null default 'requested' check (status in ('requested', 'approved', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (opportunity_id, provider_user_id)
);

create table if not exists matchbrief.intro_shares (
  id uuid primary key default gen_random_uuid(),
  intro_request_id uuid not null unique references matchbrief.intro_requests(id) on delete cascade,
  request_id uuid not null references matchbrief.buyer_requests(id) on delete cascade,
  buyer_user_id text not null check (length(buyer_user_id) between 1 and 128),
  provider_user_id text not null check (length(provider_user_id) between 1 and 128),
  contact_name text not null,
  contact_email text not null check (position('@' in contact_email) > 1),
  contact_phone text not null default '',
  company_name text not null,
  consent_version text not null,
  approved_at timestamptz not null default now()
);

create table if not exists matchbrief.memberships (
  provider_user_id text primary key check (length(provider_user_id) between 1 and 128),
  plan_id text not null default 'free' check (plan_id in ('free', 'growth', 'scale')),
  status text not null default 'active' check (status in ('active', 'suspended', 'cancelled')),
  opportunities_used integer not null default 0 check (opportunities_used >= 0),
  opportunities_limit integer not null default 3 check (opportunities_limit >= 0),
  intro_requests_used integer not null default 0 check (intro_requests_used >= 0),
  intro_requests_limit integer not null default 3 check (intro_requests_limit >= 0),
  credits integer not null default 0 check (credits >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists matchbrief.abuse_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_user_id text check (reporter_user_id is null or length(reporter_user_id) between 1 and 128),
  target_type text not null check (target_type in ('provider', 'buyer_request', 'user', 'other')),
  target_id text not null check (length(target_id) between 1 and 120),
  reason text not null check (reason in ('spam', 'fraud', 'abuse', 'privacy', 'quality', 'other')),
  details text not null check (length(details) between 20 and 2000),
  reporter_email text not null default '' check (length(reporter_email) <= 254),
  status text not null default 'open' check (status in ('open', 'reviewing', 'resolved', 'dismissed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists matchbrief.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 80),
  email text not null check (position('@' in email) > 1),
  topic text not null check (topic in ('general', 'provider', 'privacy', 'security', 'press')),
  message text not null check (length(message) between 20 and 2000),
  status text not null default 'new' check (status in ('new', 'reviewing', 'resolved')),
  sender_user_id text,
  resolved_at timestamptz,
  resolved_by text,
  created_at timestamptz not null default now()
);
alter table matchbrief.contact_messages add column if not exists sender_user_id text;
alter table matchbrief.contact_messages add column if not exists resolved_at timestamptz;
alter table matchbrief.contact_messages add column if not exists resolved_by text;
create index if not exists contact_messages_sender_user_id_idx
  on matchbrief.contact_messages(sender_user_id, created_at desc);

create table if not exists matchbrief.audit_log (
  id bigint generated always as identity primary key,
  action text not null check (length(action) <= 80),
  actor_user_id text,
  target_type text,
  target_id text,
  detail text not null default '' check (length(detail) <= 2000),
  created_at timestamptz not null default now()
);

create table if not exists matchbrief.rate_limits (
  key text primary key check (length(key) <= 200),
  action text not null,
  window_start timestamptz not null,
  count integer not null default 1 check (count >= 0),
  expires_at timestamptz not null
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------

create index if not exists providers_verification_idx on matchbrief.providers (verification_status);
create index if not exists providers_owner_idx on matchbrief.providers (owner_user_id);
create index if not exists buyer_requests_buyer_idx on matchbrief.buyer_requests (buyer_user_id, created_at desc);
create index if not exists request_contacts_buyer_idx on matchbrief.request_contacts (buyer_user_id);
create index if not exists matches_buyer_idx on matchbrief.matches (buyer_user_id, request_id);
create index if not exists opportunities_provider_idx on matchbrief.provider_opportunities (provider_user_id, created_at desc);
create index if not exists opportunities_request_idx on matchbrief.provider_opportunities (request_id);
create index if not exists intro_requests_buyer_idx on matchbrief.intro_requests (buyer_user_id, created_at desc);
create index if not exists intro_requests_provider_idx on matchbrief.intro_requests (provider_user_id, created_at desc);
create index if not exists intro_shares_provider_idx on matchbrief.intro_shares (provider_user_id);
create index if not exists abuse_reports_status_idx on matchbrief.abuse_reports (status, created_at desc);
create index if not exists audit_log_created_idx on matchbrief.audit_log (created_at desc);
create index if not exists rate_limits_expires_idx on matchbrief.rate_limits (expires_at);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function matchbrief.raise_app(p_code text, p_message text)
returns void
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
begin
  raise exception using message = p_code, detail = p_message, errcode = 'P0001';
end;
$$;

create or replace function matchbrief.require_user()
returns text
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := nullif(auth.user_id(), '');
begin
  if v_uid is null then
    perform matchbrief.raise_app('AUTH_REQUIRED', 'Sign in to continue.');
  end if;
  return v_uid;
end;
$$;

create or replace function matchbrief.is_admin(p_user_id text)
returns boolean
language sql
stable
security definer
set search_path = matchbrief, pg_temp
as $$
  select coalesce((select is_admin from matchbrief.profiles where user_id = p_user_id), false);
$$;

create or replace function matchbrief.require_admin()
returns text
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
begin
  if not matchbrief.is_admin(v_uid) then
    perform matchbrief.raise_app('ADMIN_REQUIRED', 'Admin access is required.');
  end if;
  return v_uid;
end;
$$;

create or replace function matchbrief.require_role(p_roles text[])
returns text
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_role text;
begin
  select role into v_role from matchbrief.profiles where user_id = v_uid;
  if v_role is null then
    perform matchbrief.raise_app('PROFILE_REQUIRED', 'Complete your account profile before continuing.');
  end if;
  if not (v_role = any(p_roles)) then
    perform matchbrief.raise_app('FORBIDDEN', 'This action is not available to your account type.');
  end if;
  return v_uid;
end;
$$;

create or replace function matchbrief.humanize(p_value text)
returns text
language sql
immutable
as $$
  select initcap(replace(coalesce(p_value, ''), '_', ' '));
$$;

create or replace function matchbrief.array_overlap_count(p_left text[], p_right text[])
returns integer
language sql
immutable
as $$
  select count(*)::integer
  from unnest(coalesce(p_left, '{}'::text[])) as item
  where item = any (coalesce(p_right, '{}'::text[]));
$$;

create or replace function matchbrief.budget_rank(p_id text)
returns integer
language sql
immutable
as $$
  select case p_id
    when 'under_5k' then 0
    when '5k_15k' then 1
    when '15k_50k' then 2
    when '50k_100k' then 3
    when '100k_plus' then 4
    else null
  end;
$$;

create or replace function matchbrief.timeline_rank(p_id text)
returns integer
language sql
immutable
as $$
  select case p_id
    when 'urgent_2w' then 0
    when '1_2m' then 1
    when '2_4m' then 2
    when 'flexible' then 3
    else null
  end;
$$;

create or replace function matchbrief.availability_rank(p_id text)
returns integer
language sql
immutable
as $$
  select case p_id
    when 'immediate' then 0
    when '2_4w' then 1
    when '1_3m' then 2
    when 'not_available' then 3
    else 99
  end;
$$;

create or replace function matchbrief.region_overlaps(p_region text, p_regions text[])
returns boolean
language sql
immutable
as $$
  select coalesce('global' = any(p_regions) or p_region = any(p_regions) or p_region = 'global', false);
$$;

create or replace function matchbrief.coverage_points(
  p_brief_coverage text,
  p_provider_coverage text[],
  p_brief_region text,
  p_provider_regions text[]
)
returns integer
language plpgsql
immutable
as $$
declare
  v_has text[];
  v_region_ok boolean;
begin
  v_has := coalesce(p_provider_coverage, '{}'::text[]);
  v_region_ok := matchbrief.region_overlaps(p_brief_region, p_provider_regions);

  if p_brief_coverage = 'remote_global' then
    if 'remote_global' = any(v_has) then return 15; end if;
    if 'remote_regional' = any(v_has) then return 6; end if;
    return 0;
  elsif p_brief_coverage = 'remote_regional' then
    if 'remote_global' = any(v_has) then return 15; end if;
    if 'remote_regional' = any(v_has) and v_region_ok then return 15; end if;
    if 'hybrid' = any(v_has) and v_region_ok then return 10; end if;
    return 0;
  elsif p_brief_coverage = 'hybrid' then
    if 'hybrid' = any(v_has) and v_region_ok then return 15; end if;
    if 'remote_global' = any(v_has) then return 12; end if;
    if 'remote_regional' = any(v_has) and v_region_ok then return 8; end if;
    if 'onsite_local' = any(v_has) and v_region_ok then return 5; end if;
    return 0;
  elsif p_brief_coverage = 'onsite_local' then
    if 'onsite_local' = any(v_has) and v_region_ok then return 15; end if;
    if 'hybrid' = any(v_has) and v_region_ok then return 8; end if;
    return 0;
  end if;
  return 0;
end;
$$;

create or replace function matchbrief.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on matchbrief.profiles;
create trigger profiles_touch before update on matchbrief.profiles
  for each row execute function matchbrief.touch_updated_at();

drop trigger if exists providers_touch on matchbrief.providers;
create trigger providers_touch before update on matchbrief.providers
  for each row execute function matchbrief.touch_updated_at();

drop trigger if exists buyer_requests_touch on matchbrief.buyer_requests;
create trigger buyer_requests_touch before update on matchbrief.buyer_requests
  for each row execute function matchbrief.touch_updated_at();

drop trigger if exists intro_requests_touch on matchbrief.intro_requests;
create trigger intro_requests_touch before update on matchbrief.intro_requests
  for each row execute function matchbrief.touch_updated_at();

drop trigger if exists abuse_reports_touch on matchbrief.abuse_reports;
create trigger abuse_reports_touch before update on matchbrief.abuse_reports
  for each row execute function matchbrief.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Matching (authoritative server-side scoring)
-- ---------------------------------------------------------------------------

create or replace function matchbrief.score_provider(p_request_id uuid, p_provider_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_req matchbrief.buyer_requests%rowtype;
  v_prov matchbrief.providers%rowtype;
  v_requested integer;
  v_overlap integer;
  v_cap_points integer;
  v_budget_points integer := 0;
  v_timeline_points integer := 0;
  v_coverage integer := 0;
  v_language integer := 0;
  v_availability integer := 0;
  v_verification integer := 0;
  v_score integer;
  v_diff integer;
  v_reasons jsonb := '[]'::jsonb;
  v_uncertainties jsonb := '[]'::jsonb;
begin
  select * into v_req from matchbrief.buyer_requests where id = p_request_id;
  select * into v_prov from matchbrief.providers where id = p_provider_id;
  if v_req.id is null or v_prov.id is null then
    return null;
  end if;
  if v_prov.verification_status <> 'verified' then
    return null;
  end if;
  if not (v_prov.categories @> array[v_req.category]) then
    return null;
  end if;

  v_requested := coalesce(cardinality(v_req.capabilities), 0);
  v_overlap := matchbrief.array_overlap_count(v_req.capabilities, v_prov.capabilities);
  if v_overlap = 0 or v_requested = 0 then
    return null;
  end if;

  v_cap_points := round((v_overlap::numeric / v_requested::numeric) * 30)::integer;
  v_reasons := v_reasons || jsonb_build_array('Category match: ' || matchbrief.humanize(v_req.category) || '.');
  if v_overlap = v_requested then
    v_reasons := v_reasons || jsonb_build_array('Covers all ' || v_requested || ' requested capabilities.');
  else
    v_reasons := v_reasons || jsonb_build_array('Covers ' || v_overlap || ' of ' || v_requested || ' requested capabilities.');
    v_uncertainties := v_uncertainties || jsonb_build_array('Not listed for some requested capabilities.');
  end if;

  if v_req.budget_band = any (v_prov.budget_bands) then
    v_budget_points := 20;
    v_reasons := v_reasons || jsonb_build_array('Works within your budget band.');
  else
    select min(abs(matchbrief.budget_rank(b) - matchbrief.budget_rank(v_req.budget_band)))
      into v_diff
      from unnest(v_prov.budget_bands) as b
      where matchbrief.budget_rank(b) is not null;
    if v_diff = 1 then
      v_budget_points := 12;
      v_reasons := v_reasons || jsonb_build_array('Budget bands are adjacent; confirm pricing.');
      v_uncertainties := v_uncertainties || jsonb_build_array('Confirm the commercial fit.');
    end if;
  end if;

  if v_req.timeline = any (v_prov.timelines) then
    v_timeline_points := 15;
    v_reasons := v_reasons || jsonb_build_array('Can deliver in your requested window.');
  elsif 'flexible' = any (v_prov.timelines) then
    v_timeline_points := 10;
    v_reasons := v_reasons || jsonb_build_array('Works on a flexible timeline that can fit your window.');
    v_uncertainties := v_uncertainties || jsonb_build_array('Confirm the delivery date.');
  else
    select min(abs(matchbrief.timeline_rank(t) - matchbrief.timeline_rank(v_req.timeline)))
      into v_diff
      from unnest(v_prov.timelines) as t
      where matchbrief.timeline_rank(t) is not null;
    if v_diff = 1 then
      v_timeline_points := 8;
      v_reasons := v_reasons || jsonb_build_array('Delivery windows are adjacent; the date may need negotiation.');
      v_uncertainties := v_uncertainties || jsonb_build_array('Confirm a realistic start and finish date.');
    end if;
  end if;

  v_coverage := matchbrief.coverage_points(v_req.coverage, v_prov.coverage, v_req.region, v_prov.regions);
  if v_coverage > 0 then
    v_reasons := v_reasons || jsonb_build_array('Coverage fits your working preference.');
    if v_coverage < 15 then
      v_uncertainties := v_uncertainties || jsonb_build_array('Confirm coverage for your region.');
    end if;
  end if;

  if v_req.language = any (v_prov.languages) then
    v_language := 10;
    v_reasons := v_reasons || jsonb_build_array('Works in your preferred language.');
  elsif 'en' = any (v_prov.languages) then
    v_language := 4;
    v_reasons := v_reasons || jsonb_build_array('Does not list your language; English is available.');
    v_uncertainties := v_uncertainties || jsonb_build_array('The provider does not list your preferred language.');
  end if;

  if matchbrief.availability_rank(v_prov.availability) <= matchbrief.availability_rank(v_req.availability) then
    v_availability := 5;
    v_reasons := v_reasons || jsonb_build_array('Available within your requested start.');
  else
    v_uncertainties := v_uncertainties || jsonb_build_array('The stated availability is later than your requested start.');
  end if;

  if v_prov.verification_status = 'verified' then
    v_verification := 5;
    v_reasons := v_reasons || jsonb_build_array('Profile is verified by MatchBrief.');
  end if;

  v_score := v_cap_points + v_budget_points + v_timeline_points + v_coverage + v_language + v_availability + v_verification;
  return jsonb_build_object(
    'score', v_score,
    'breakdown', jsonb_build_object(
      'capabilities', v_cap_points,
      'budget', v_budget_points,
      'timeline', v_timeline_points,
      'coverage', v_coverage,
      'language', v_language,
      'availability', v_availability,
      'verification', v_verification
    ),
    'reasons', v_reasons,
    'uncertainties', v_uncertainties
  );
end;
$$;

create or replace function matchbrief.generate_matches(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_req matchbrief.buyer_requests%rowtype;
  v_uid text;
  v_now timestamptz := now();
  v_matches jsonb := '[]'::jsonb;
  v_match record;
  v_scored jsonb;
  v_score integer;
  v_match_id uuid;
  v_opp_id uuid;
  v_membership matchbrief.memberships%rowtype;
  v_anon jsonb;
  v_count integer := 0;
begin
  select * into v_req from matchbrief.buyer_requests where id = p_request_id;
  if v_req.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'Brief not found.');
  end if;
  v_uid := matchbrief.require_user();
  if v_req.buyer_user_id <> v_uid then
    perform matchbrief.raise_app('FORBIDDEN', 'This brief does not belong to your account.');
  end if;

  if exists (select 1 from matchbrief.matches where request_id = p_request_id) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'requestId', m.request_id, 'providerId', m.provider_id,
      'providerName', m.provider_name, 'providerSlug', m.provider_slug,
      'provider', m.provider, 'score', m.score, 'breakdown', m.breakdown,
      'reasons', m.reasons, 'uncertainties', m.uncertainties,
      'status', m.status, 'createdAt', m.created_at
    ) order by m.score desc, m.provider_id), '[]'::jsonb)
    into v_matches
    from matchbrief.matches m where m.request_id = p_request_id;
    return jsonb_build_object('matches', v_matches, 'meta', jsonb_build_object(
      'matchingVersion', 'rules-v1-sql', 'threshold', 45, 'limit', 3,
      'returned', jsonb_array_length(v_matches),
      'disclaimer', 'Match scores are relevance signals, not rankings or guarantees.'
    ));
  end if;

  for v_match in
    select * from (
      select
        p.id as provider_id,
        p.owner_user_id as provider_user_id,
        p.name,
        p.slug,
        jsonb_build_object(
          'id', p.id,
          'slug', p.slug,
          'name', p.name,
          'tagline', p.tagline,
          'description', p.description,
          'website', p.website,
          'categories', to_jsonb(p.categories),
          'capabilities', to_jsonb(p.capabilities),
          'budgetBands', to_jsonb(p.budget_bands),
          'timelines', to_jsonb(p.timelines),
          'coverage', to_jsonb(p.coverage),
          'regions', to_jsonb(p.regions),
          'languages', to_jsonb(p.languages),
          'availability', p.availability,
          'teamSize', p.team_size,
          'foundedYear', p.founded_year,
          'verificationStatus', p.verification_status,
          'verifiedAt', p.verified_at,
          'publishedAt', p.published_at
        ) as provider_public,
        matchbrief.score_provider(p_request_id, p.id) as scored
      from matchbrief.providers p
      where p.verification_status = 'verified'
        and p.categories @> array[v_req.category]
    ) s
    where (s.scored->>'score')::integer >= 45
    order by (s.scored->>'score')::integer desc, s.provider_id asc
    limit 3
  loop
    v_scored := v_match.scored;
    v_score := (v_scored->>'score')::integer;
    insert into matchbrief.matches (
      request_id, buyer_user_id, provider_id, provider_name, provider_slug, provider,
      score, breakdown, reasons, uncertainties, status, created_at
    ) values (
      p_request_id, v_req.buyer_user_id, v_match.provider_id, v_match.name, v_match.slug, v_match.provider_public,
      v_score, v_scored->'breakdown', v_scored->'reasons', v_scored->'uncertainties', 'suggested', v_now
    ) returning id into v_match_id;

    v_anon := jsonb_build_object(
      'category', v_req.category,
      'capabilities', to_jsonb(v_req.capabilities),
      'budgetBand', v_req.budget_band,
      'timeline', v_req.timeline,
      'coverage', v_req.coverage,
      'region', v_req.region,
      'language', v_req.language,
      'availability', v_req.availability
    );

    insert into matchbrief.memberships (provider_user_id) values (v_match.provider_user_id)
      on conflict (provider_user_id) do nothing;
    select * into v_membership from matchbrief.memberships
      where provider_user_id = v_match.provider_user_id for update;
    if v_membership.opportunities_used < v_membership.opportunities_limit then
      insert into matchbrief.provider_opportunities (
        provider_user_id, request_id, match_id, brief, score, reasons, uncertainties, status, created_at
      ) values (
        v_match.provider_user_id, p_request_id, v_match_id, v_anon, v_score,
        v_scored->'reasons', v_scored->'uncertainties', 'new', v_now
      ) returning id into v_opp_id;
      update matchbrief.memberships
        set opportunities_used = opportunities_used + 1, updated_at = v_now
        where provider_user_id = v_match.provider_user_id;
    end if;

    v_matches := v_matches || jsonb_build_array(jsonb_build_object(
      'id', v_match_id,
      'requestId', p_request_id,
      'providerId', v_match.provider_id,
      'providerName', v_match.name,
      'providerSlug', v_match.slug,
      'provider', v_match.provider_public,
      'score', v_score,
      'breakdown', v_scored->'breakdown',
      'reasons', v_scored->'reasons',
      'uncertainties', v_scored->'uncertainties',
      'status', 'suggested',
      'createdAt', v_now
    ));
    v_count := v_count + 1;
  end loop;

  update matchbrief.buyer_requests
    set status = case when v_count > 0 then 'matched' else 'submitted' end
    where id = p_request_id;

  return jsonb_build_object('matches', v_matches, 'meta', jsonb_build_object(
    'matchingVersion', 'rules-v1-sql', 'threshold', 45, 'limit', 3,
    'returned', v_count,
    'disclaimer', 'Match scores are relevance signals, not rankings or guarantees.'
  ));
end;
$$;

create or replace function matchbrief.create_buyer_request(p_brief jsonb, p_contact jsonb, p_consent jsonb)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_role(array['buyer', 'both']);
  v_request_id uuid;
  v_result jsonb;
  v_title text;
  v_summary text;
begin
  if coalesce((p_consent->>'contactShare')::boolean, false) is not true
     or coalesce((p_consent->>'privacy')::boolean, false) is not true
     or coalesce((p_consent->>'terms')::boolean, false) is not true then
    perform matchbrief.raise_app('VALIDATION', 'Explicit consent is required before a brief can be submitted.');
  end if;

  v_title := nullif(trim(coalesce(p_brief->>'projectTitle', '')), '');
  v_summary := nullif(trim(coalesce(p_brief->>'projectSummary', '')), '');
  if v_title is null or v_summary is null or length(v_title) < 4 or length(v_summary) < 30 then
    perform matchbrief.raise_app('VALIDATION', 'The brief is incomplete.');
  end if;
  if coalesce(p_brief->>'category', '') = '' or coalesce(p_brief->>'budgetBand', '') = ''
     or coalesce(p_brief->>'timeline', '') = '' or coalesce(p_brief->>'coverage', '') = ''
     or coalesce(p_brief->>'region', '') = '' or coalesce(p_brief->>'language', '') = ''
     or coalesce(p_brief->>'availability', '') = '' then
    perform matchbrief.raise_app('VALIDATION', 'The brief is incomplete.');
  end if;
  if coalesce(p_contact->>'contactName', '') = '' or coalesce(p_contact->>'contactEmail', '') = ''
     or coalesce(p_contact->>'companyName', '') = '' then
    perform matchbrief.raise_app('VALIDATION', 'A contact name, email and company are required.');
  end if;

  if not matchbrief.consume_rate_limit('buyer_request:' || v_uid, 5, 3600) then
    perform matchbrief.raise_app('RATE_LIMITED', 'Too many briefs. Try again later.');
  end if;

  if exists (
    select 1 from matchbrief.buyer_requests
    where buyer_user_id = v_uid
      and lower(project_title) = lower(v_title)
      and lower(project_summary) = lower(v_summary)
      and created_at > now() - interval '10 minutes'
  ) then
    perform matchbrief.raise_app('DUPLICATE', 'An identical brief was submitted recently.');
  end if;

  insert into matchbrief.buyer_requests (
    buyer_user_id, category, capabilities, budget_band, timeline, coverage, region, language,
    availability, project_title, project_summary, company_name, website, notes, status, consent_version
  ) values (
    v_uid,
    p_brief->>'category',
    array(select jsonb_array_elements_text(coalesce(p_brief->'capabilities', '[]'::jsonb))),
    p_brief->>'budgetBand',
    p_brief->>'timeline',
    p_brief->>'coverage',
    p_brief->>'region',
    p_brief->>'language',
    p_brief->>'availability',
    v_title,
    v_summary,
    coalesce(p_brief->>'companyName', ''),
    coalesce(p_brief->>'website', ''),
    coalesce(p_brief->>'notes', ''),
    'submitted',
    coalesce(p_consent->>'consentVersion', '2026-12-pilot')
  ) returning id into v_request_id;

  insert into matchbrief.request_contacts (
    request_id, buyer_user_id, contact_name, contact_email, contact_phone, contact_role, company_name, consent_version
  ) values (
    v_request_id, v_uid,
    p_contact->>'contactName',
    lower(p_contact->>'contactEmail'),
    coalesce(p_contact->>'contactPhone', ''),
    coalesce(p_contact->>'contactRole', ''),
    p_contact->>'companyName',
    coalesce(p_consent->>'consentVersion', '2026-12-pilot')
  );

  v_result := matchbrief.generate_matches(v_request_id);
  perform matchbrief.write_audit('buyer_request.created', v_uid, 'buyer_request', v_request_id::text,
    coalesce(jsonb_array_length(v_result->'matches'), 0) || ' matches');

  return jsonb_build_object(
    'ok', true,
    'request', jsonb_build_object(
      'id', v_request_id,
      'category', p_brief->>'category',
      'capabilities', coalesce(p_brief->'capabilities', '[]'::jsonb),
      'budgetBand', p_brief->>'budgetBand',
      'timeline', p_brief->>'timeline',
      'coverage', p_brief->>'coverage',
      'region', p_brief->>'region',
      'language', p_brief->>'language',
      'availability', p_brief->>'availability',
      'projectTitle', v_title,
      'projectSummary', v_summary,
      'status', case when jsonb_array_length(v_result->'matches') > 0 then 'matched' else 'submitted' end,
      'createdAt', now()
    ),
    'matches', v_result->'matches',
    'meta', v_result->'meta'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Rate limiting and audit
-- ---------------------------------------------------------------------------

create or replace function matchbrief.consume_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_row matchbrief.rate_limits%rowtype;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    return false;
  end if;
  insert into matchbrief.rate_limits (key, action, window_start, count, expires_at)
  values (left(p_key, 200), split_part(p_key, ':', 1), v_now, 1, v_now + make_interval(secs => p_window_seconds))
  on conflict (key) do update
    set count = case
          when matchbrief.rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now then 1
          else matchbrief.rate_limits.count + 1
        end,
        window_start = case
          when matchbrief.rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now then v_now
          else matchbrief.rate_limits.window_start
        end,
        expires_at = case
          when matchbrief.rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now
            then v_now + make_interval(secs => p_window_seconds)
          else matchbrief.rate_limits.expires_at
        end
  returning * into v_row;
  return v_row.count <= p_limit;
end;
$$;

create or replace function matchbrief.write_audit(
  p_action text,
  p_actor_user_id text,
  p_target_type text,
  p_target_id text,
  p_detail text default ''
)
returns void
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
begin
  insert into matchbrief.audit_log (action, actor_user_id, target_type, target_id, detail)
  values (left(p_action, 80), p_actor_user_id, left(p_target_type, 40), left(p_target_id, 120), left(coalesce(p_detail, ''), 2000));
end;
$$;

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

create or replace function matchbrief.upsert_profile(p_role text, p_display_name text default '')
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
begin
  if p_role is null or p_role not in ('buyer', 'provider', 'both') then
    perform matchbrief.raise_app('VALIDATION', 'Choose a valid account type.');
  end if;
  insert into matchbrief.profiles (user_id, role, display_name)
  values (v_uid, p_role, left(coalesce(p_display_name, ''), 120))
  on conflict (user_id) do update
    set role = excluded.role,
        display_name = case when excluded.display_name = '' then matchbrief.profiles.display_name else excluded.display_name end,
        updated_at = now();
  return jsonb_build_object('userId', v_uid, 'role', p_role, 'displayName', left(coalesce(p_display_name, ''), 120));
end;
$$;

create or replace function matchbrief.current_profile()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_profile jsonb;
begin
  select jsonb_build_object(
    'userId', user_id,
    'role', role,
    'displayName', display_name,
    'isAdmin', is_admin
  ) into v_profile
  from matchbrief.profiles where user_id = v_uid;
  if v_profile is null then
    return jsonb_build_object('userId', v_uid, 'role', null, 'displayName', '', 'isAdmin', false, 'needsProfile', true);
  end if;
  return v_profile;
end;
$$;

-- ---------------------------------------------------------------------------
-- Public directory (the only unauthenticated read path)
-- ---------------------------------------------------------------------------

create or replace function matchbrief.public_provider_directory(
  p_search text default null,
  p_category text default null,
  p_region text default null,
  p_language text default null,
  p_coverage text default null,
  p_availability text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'slug', p.slug,
    'name', p.name,
    'tagline', p.tagline,
    'description', p.description,
    'website', p.website,
    'categories', to_jsonb(p.categories),
    'capabilities', to_jsonb(p.capabilities),
    'budgetBands', to_jsonb(p.budget_bands),
    'timelines', to_jsonb(p.timelines),
    'coverage', to_jsonb(p.coverage),
    'regions', to_jsonb(p.regions),
    'languages', to_jsonb(p.languages),
    'availability', p.availability,
    'teamSize', p.team_size,
    'foundedYear', p.founded_year,
    'verificationStatus', p.verification_status,
    'verifiedAt', p.verified_at,
    'publishedAt', p.published_at
  ) order by p.name), '[]'::jsonb)
  into v_result
  from matchbrief.providers p
  where p.verification_status = 'verified'
    and (coalesce(p_search, '') = '' or (p.name || ' ' || p.tagline || ' ' || p.description || ' ' ||
      array_to_string(p.capabilities, ' ') || ' ' || array_to_string(p.categories, ' ')) ilike '%' || p_search || '%')
    and (coalesce(p_category, '') = '' or p_category = any (p.categories))
    and (coalesce(p_region, '') = '' or 'global' = any (p.regions) or p_region = any (p.regions))
    and (coalesce(p_language, '') = '' or p_language = any (p.languages))
    and (coalesce(p_coverage, '') = '' or p_coverage = any (p.coverage))
    and (coalesce(p_availability, '') = '' or p_availability = p.availability);
  return v_result;
end;
$$;

create or replace function matchbrief.public_provider_by_slug(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'id', p.id,
    'slug', p.slug,
    'name', p.name,
    'tagline', p.tagline,
    'description', p.description,
    'website', p.website,
    'categories', to_jsonb(p.categories),
    'capabilities', to_jsonb(p.capabilities),
    'budgetBands', to_jsonb(p.budget_bands),
    'timelines', to_jsonb(p.timelines),
    'coverage', to_jsonb(p.coverage),
    'regions', to_jsonb(p.regions),
    'languages', to_jsonb(p.languages),
    'availability', p.availability,
    'teamSize', p.team_size,
    'foundedYear', p.founded_year,
    'verificationStatus', p.verification_status,
    'verifiedAt', p.verified_at,
    'publishedAt', p.published_at
  ) into v_result
  from matchbrief.providers p
  where p.slug = p_slug and p.verification_status = 'verified';
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Provider profile
-- ---------------------------------------------------------------------------

create or replace function matchbrief.provider_profile()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_result jsonb;
begin
  select jsonb_build_object(
    'id', p.id,
    'slug', p.slug,
    'name', p.name,
    'tagline', p.tagline,
    'description', p.description,
    'website', p.website,
    'categories', to_jsonb(p.categories),
    'capabilities', to_jsonb(p.capabilities),
    'budgetBands', to_jsonb(p.budget_bands),
    'timelines', to_jsonb(p.timelines),
    'coverage', to_jsonb(p.coverage),
    'regions', to_jsonb(p.regions),
    'languages', to_jsonb(p.languages),
    'availability', p.availability,
    'teamSize', p.team_size,
    'foundedYear', p.founded_year,
    'contactEmail', p.contact_email,
    'contactPhone', p.contact_phone,
    'verificationStatus', p.verification_status,
    'verifiedAt', p.verified_at,
    'publishedAt', p.published_at,
    'createdAt', p.created_at,
    'updatedAt', p.updated_at
  ) into v_result
  from matchbrief.providers p where p.owner_user_id = v_uid;
  return v_result;
end;
$$;

create or replace function matchbrief.submit_provider_profile(p_profile jsonb)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_role(array['provider', 'both']);
  v_slug text;
  v_provider matchbrief.providers%rowtype;
begin
  v_slug := coalesce(
    nullif(trim(p_profile->>'slug'), ''),
    trim(both '-' from regexp_replace(lower(coalesce(p_profile->>'name', '')), '[^a-z0-9]+', '-', 'g'))
  );
  if v_slug is null or v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    perform matchbrief.raise_app('VALIDATION', 'A valid provider slug is required.');
  end if;
  if coalesce(p_profile->>'name', '') = '' or coalesce(p_profile->>'contactEmail', '') = '' then
    perform matchbrief.raise_app('VALIDATION', 'A provider name and contact email are required.');
  end if;

  insert into matchbrief.providers (
    owner_user_id, slug, name, tagline, description, website, categories, capabilities,
    budget_bands, timelines, coverage, regions, languages, availability, team_size,
    founded_year, contact_email, contact_phone
  ) values (
    v_uid, v_slug,
    p_profile->>'name',
    coalesce(p_profile->>'tagline', ''),
    coalesce(p_profile->>'description', ''),
    coalesce(p_profile->>'website', ''),
    array(select jsonb_array_elements_text(coalesce(p_profile->'categories', '[]'::jsonb))),
    array(select jsonb_array_elements_text(coalesce(p_profile->'capabilities', '[]'::jsonb))),
    array(select jsonb_array_elements_text(coalesce(p_profile->'budgetBands', '[]'::jsonb))),
    array(select jsonb_array_elements_text(coalesce(p_profile->'timelines', '[]'::jsonb))),
    array(select jsonb_array_elements_text(coalesce(p_profile->'coverage', '[]'::jsonb))),
    array(select jsonb_array_elements_text(coalesce(p_profile->'regions', '[]'::jsonb))),
    array(select jsonb_array_elements_text(coalesce(p_profile->'languages', '[]'::jsonb))),
    p_profile->>'availability',
    p_profile->>'teamSize',
    nullif(p_profile->>'foundedYear', '')::integer,
    lower(p_profile->>'contactEmail'),
    coalesce(p_profile->>'contactPhone', '')
  )
  on conflict (owner_user_id) do update set
    slug = excluded.slug,
    name = excluded.name,
    tagline = excluded.tagline,
    description = excluded.description,
    website = excluded.website,
    categories = excluded.categories,
    capabilities = excluded.capabilities,
    budget_bands = excluded.budget_bands,
    timelines = excluded.timelines,
    coverage = excluded.coverage,
    regions = excluded.regions,
    languages = excluded.languages,
    availability = excluded.availability,
    team_size = excluded.team_size,
    founded_year = excluded.founded_year,
    contact_email = excluded.contact_email,
    contact_phone = excluded.contact_phone,
    updated_at = now()
  returning * into v_provider;

  insert into matchbrief.memberships (provider_user_id) values (v_uid)
    on conflict (provider_user_id) do nothing;
  perform matchbrief.write_audit('provider.submitted', v_uid, 'provider', v_provider.id::text, v_provider.verification_status);

  return jsonb_build_object(
    'ok', true,
    'status', v_provider.verification_status,
    'profile', matchbrief.provider_profile()
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Dashboards
-- ---------------------------------------------------------------------------

create or replace function matchbrief.buyer_requests()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'category', r.category,
    'capabilities', to_jsonb(r.capabilities),
    'budgetBand', r.budget_band,
    'timeline', r.timeline,
    'coverage', r.coverage,
    'region', r.region,
    'language', r.language,
    'availability', r.availability,
    'projectTitle', r.project_title,
    'projectSummary', r.project_summary,
    'companyName', r.company_name,
    'website', r.website,
    'notes', r.notes,
    'status', r.status,
    'createdAt', r.created_at,
    'updatedAt', r.updated_at,
    'matches', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'requestId', m.request_id,
        'providerId', m.provider_id,
        'providerName', m.provider_name,
        'providerSlug', m.provider_slug,
        'provider', m.provider,
        'score', m.score,
        'breakdown', m.breakdown,
        'reasons', m.reasons,
        'uncertainties', m.uncertainties,
        'status', m.status,
        'createdAt', m.created_at
      ) order by m.score desc, m.provider_id)
      from matchbrief.matches m where m.request_id = r.id
    ), '[]'::jsonb),
    'contact', (
      select jsonb_build_object(
        'contactName', c.contact_name,
        'contactEmail', c.contact_email,
        'contactPhone', c.contact_phone,
        'contactRole', c.contact_role,
        'companyName', c.company_name,
        'consentVersion', c.consent_version
      ) from matchbrief.request_contacts c where c.request_id = r.id
    )
  ) order by r.created_at desc), '[]'::jsonb)
  into v_result
  from matchbrief.buyer_requests r
  where r.buyer_user_id = v_uid;
  return v_result;
end;
$$;

create or replace function matchbrief.buyer_intros()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'requestId', i.request_id,
    'status', i.status,
    'createdAt', i.created_at,
    'updatedAt', i.updated_at,
    'provider', (
      select jsonb_build_object('id', p.id, 'slug', p.slug, 'name', p.name, 'tagline', p.tagline)
      from matchbrief.providers p where p.owner_user_id = i.provider_user_id
    )
  ) order by i.created_at desc), '[]'::jsonb)
  into v_result
  from matchbrief.intro_requests i
  where i.buyer_user_id = v_uid;
  return v_result;
end;
$$;

create or replace function matchbrief.provider_opportunities_feed()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id,
    'requestId', o.request_id,
    'brief', o.brief,
    'score', o.score,
    'reasons', o.reasons,
    'uncertainties', o.uncertainties,
    'status', o.status,
    'createdAt', o.created_at,
    'contactUnlocked', (s.id is not null),
    'contact', case when s.id is null then null else jsonb_build_object(
      'contactName', s.contact_name,
      'contactEmail', s.contact_email,
      'contactPhone', s.contact_phone,
      'companyName', s.company_name,
      'approvedAt', s.approved_at,
      'consentVersion', s.consent_version
    ) end,
    'intro', (
      select jsonb_build_object('id', i.id, 'status', i.status, 'createdAt', i.created_at)
      from matchbrief.intro_requests i
      where i.opportunity_id = o.id and i.provider_user_id = v_uid
    )
  ) order by o.created_at desc), '[]'::jsonb)
  into v_result
  from matchbrief.provider_opportunities o
  left join matchbrief.intro_requests i on i.opportunity_id = o.id and i.provider_user_id = v_uid
  left join matchbrief.intro_shares s on s.intro_request_id = i.id
  where o.provider_user_id = v_uid;
  return v_result;
end;
$$;

create or replace function matchbrief.provider_membership()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_result jsonb;
begin
  select jsonb_build_object(
    'providerUserId', provider_user_id,
    'planId', plan_id,
    'status', status,
    'opportunitiesUsed', opportunities_used,
    'opportunitiesLimit', opportunities_limit,
    'introRequestsUsed', intro_requests_used,
    'introRequestsLimit', intro_requests_limit,
    'credits', credits,
    'updatedAt', updated_at
  ) into v_result
  from matchbrief.memberships where provider_user_id = v_uid;
  if v_result is null then
    return jsonb_build_object(
      'providerUserId', v_uid, 'planId', 'free', 'status', 'active',
      'opportunitiesUsed', 0, 'opportunitiesLimit', 3,
      'introRequestsUsed', 0, 'introRequestsLimit', 3, 'credits', 0
    );
  end if;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Intro workflow
-- ---------------------------------------------------------------------------

create or replace function matchbrief.express_interest(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_opp matchbrief.provider_opportunities%rowtype;
  v_membership matchbrief.memberships%rowtype;
  v_intro_id uuid;
  v_existing uuid;
  v_buyer_user_id text;
begin
  if not matchbrief.consume_rate_limit('intro:' || v_uid, 10, 86400) then
    perform matchbrief.raise_app('RATE_LIMITED', 'Too many intro requests today. Try again later.');
  end if;
  select * into v_opp from matchbrief.provider_opportunities where id = p_opportunity_id for update;
  if v_opp.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'Opportunity not found.');
  end if;
  select buyer_user_id into v_buyer_user_id from matchbrief.buyer_requests where id = v_opp.request_id;
  if v_buyer_user_id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'The buyer brief for this opportunity is unavailable.');
  end if;
  if v_opp.provider_user_id <> v_uid then
    perform matchbrief.raise_app('FORBIDDEN', 'This opportunity is not available to your account.');
  end if;
  select id into v_existing from matchbrief.intro_requests
    where opportunity_id = p_opportunity_id and provider_user_id = v_uid;
  if v_existing is not null then
    perform matchbrief.raise_app('EXISTS', 'You already expressed interest in this opportunity.');
  end if;
  if v_opp.status <> 'new' then
    perform matchbrief.raise_app('INVALID_STATE', 'This opportunity is no longer open for interest.');
  end if;
  insert into matchbrief.memberships (provider_user_id) values (v_uid)
    on conflict (provider_user_id) do nothing;
  select * into v_membership from matchbrief.memberships
    where provider_user_id = v_uid for update;
  if v_membership.intro_requests_used >= v_membership.intro_requests_limit then
    perform matchbrief.raise_app('LIMIT_REACHED', 'Your intro allowance is used up. Payments are disabled, so no upgrade can be purchased.');
  end if;

  insert into matchbrief.intro_requests (opportunity_id, request_id, buyer_user_id, provider_user_id, status)
  values (p_opportunity_id, v_opp.request_id, v_buyer_user_id, v_uid, 'requested')
  returning id into v_intro_id;
  -- The buyer id comes from the owning request, never from the caller.

  update matchbrief.provider_opportunities set status = 'intro_requested' where id = p_opportunity_id;
  update matchbrief.matches set status = 'intro_requested' where id = v_opp.match_id;
  update matchbrief.memberships
    set intro_requests_used = intro_requests_used + 1, updated_at = now()
    where provider_user_id = v_uid;
  perform matchbrief.write_audit('intro.requested', v_uid, 'intro', v_intro_id::text, v_opp.request_id::text);

  return jsonb_build_object('ok', true, 'intro', jsonb_build_object(
    'id', v_intro_id,
    'opportunityId', p_opportunity_id,
    'requestId', v_opp.request_id,
    'status', 'requested',
    'createdAt', now()
  ));
end;
$$;

create or replace function matchbrief.approve_intro(p_intro_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_intro matchbrief.intro_requests%rowtype;
  v_contact matchbrief.request_contacts%rowtype;
  v_share matchbrief.intro_shares%rowtype;
begin
  select * into v_intro from matchbrief.intro_requests where id = p_intro_id for update;
  if v_intro.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'Intro request not found.');
  end if;
  if v_intro.buyer_user_id <> v_uid then
    perform matchbrief.raise_app('FORBIDDEN', 'This intro request does not belong to your account.');
  end if;
  if v_intro.status <> 'requested' then
    perform matchbrief.raise_app('INVALID_STATE', 'This intro is no longer awaiting your decision.');
  end if;
  select * into v_contact from matchbrief.request_contacts
    where request_id = v_intro.request_id and buyer_user_id = v_uid;
  if v_contact.id is null then
    perform matchbrief.raise_app('CONTACT_MISSING', 'The contact record for this brief is unavailable.');
  end if;

  insert into matchbrief.intro_shares (
    intro_request_id, request_id, buyer_user_id, provider_user_id,
    contact_name, contact_email, contact_phone, company_name, consent_version
  ) values (
    v_intro.id, v_intro.request_id, v_uid, v_intro.provider_user_id,
    v_contact.contact_name, v_contact.contact_email, v_contact.contact_phone,
    v_contact.company_name, v_contact.consent_version
  ) returning * into v_share;

  update matchbrief.intro_requests set status = 'approved' where id = v_intro.id;
  update matchbrief.provider_opportunities set status = 'approved' where id = v_intro.opportunity_id;
  update matchbrief.matches set status = 'approved'
    where id = (select match_id from matchbrief.provider_opportunities where id = v_intro.opportunity_id);
  perform matchbrief.write_audit('intro.approved', v_uid, 'intro', v_intro.id::text, 'contact shared with provider');

  return jsonb_build_object('ok', true, 'share', jsonb_build_object(
    'introRequestId', v_share.intro_request_id,
    'requestId', v_share.request_id,
    'contactName', v_share.contact_name,
    'contactEmail', v_share.contact_email,
    'contactPhone', v_share.contact_phone,
    'companyName', v_share.company_name,
    'approvedAt', v_share.approved_at,
    'consentVersion', v_share.consent_version
  ));
end;
$$;

create or replace function matchbrief.decline_intro(p_intro_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_intro matchbrief.intro_requests%rowtype;
begin
  select * into v_intro from matchbrief.intro_requests where id = p_intro_id for update;
  if v_intro.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'Intro request not found.');
  end if;
  if v_intro.buyer_user_id <> v_uid then
    perform matchbrief.raise_app('FORBIDDEN', 'This intro request does not belong to your account.');
  end if;
  if v_intro.status <> 'requested' then
    perform matchbrief.raise_app('INVALID_STATE', 'This intro is no longer awaiting your decision.');
  end if;
  update matchbrief.intro_requests set status = 'declined' where id = v_intro.id;
  update matchbrief.provider_opportunities set status = 'declined' where id = v_intro.opportunity_id;
  update matchbrief.matches set status = 'declined'
    where id = (select match_id from matchbrief.provider_opportunities where id = v_intro.opportunity_id);
  perform matchbrief.write_audit('intro.declined', v_uid, 'intro', v_intro.id::text, 'contact not shared');
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Abuse reports and contact messages
-- ---------------------------------------------------------------------------

create or replace function matchbrief.submit_abuse_report(
  p_target_type text,
  p_target_id text,
  p_reason text,
  p_details text,
  p_reporter_email text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_id uuid;
begin
  if not matchbrief.consume_rate_limit('abuse:' || v_uid, 3, 3600) then
    perform matchbrief.raise_app('RATE_LIMITED', 'Too many reports. Try again later.');
  end if;
  if p_target_type not in ('provider', 'buyer_request', 'user', 'other')
     or p_reason not in ('spam', 'fraud', 'abuse', 'privacy', 'quality', 'other')
     or length(coalesce(p_details, '')) < 20 or length(coalesce(p_target_id, '')) < 1 then
    perform matchbrief.raise_app('VALIDATION', 'The report is incomplete.');
  end if;
  insert into matchbrief.abuse_reports (reporter_user_id, target_type, target_id, reason, details, reporter_email)
  values (v_uid, p_target_type, left(p_target_id, 120), p_reason, left(p_details, 2000), left(coalesce(p_reporter_email, ''), 254))
  returning id into v_id;
  perform matchbrief.write_audit('abuse.reported', v_uid, p_target_type, p_target_id, p_reason);
  return jsonb_build_object('ok', true, 'report', jsonb_build_object('id', v_id, 'status', 'open'));
end;
$$;

create or replace function matchbrief.submit_contact_message(
  p_name text,
  p_email text,
  p_topic text,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_id uuid;
  v_sender_user_id text := null;
begin
  if p_topic not in ('general', 'provider', 'privacy', 'security', 'press')
     or length(coalesce(p_name, '')) < 2 or length(coalesce(p_name, '')) > 80
     or position('@' in coalesce(p_email, '')) < 2
     or length(coalesce(p_message, '')) < 20 or length(coalesce(p_message, '')) > 2000 then
    perform matchbrief.raise_app('VALIDATION', 'The message is incomplete.');
  end if;
  if not matchbrief.consume_rate_limit('contact_message:' || md5(lower(p_email)), 3, 3600) then
    perform matchbrief.raise_app('RATE_LIMITED', 'Too many messages. Try again later.');
  end if;
  if auth.jwt() ->> 'role' = 'authenticated' then
    v_sender_user_id := auth.user_id();
  end if;
  insert into matchbrief.contact_messages (name, email, topic, message, sender_user_id)
  values (left(p_name, 80), lower(left(p_email, 254)), p_topic, left(p_message, 2000), v_sender_user_id)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'message', jsonb_build_object('id', v_id, 'status', 'new'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Moderation (admin flag is set only by a database owner, never by a client)
-- ---------------------------------------------------------------------------

create or replace function matchbrief.admin_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_admin();
  v_result jsonb;
begin
  select jsonb_build_object(
    'pendingProviders', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'tagline', p.tagline, 'categories', to_jsonb(p.categories), 'website', p.website, 'verificationStatus', p.verification_status) order by p.created_at)
      from matchbrief.providers p where p.verification_status = 'pending'
    ), '[]'::jsonb),
    'verifiedProviders', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'tagline', p.tagline, 'categories', to_jsonb(p.categories), 'website', p.website, 'verificationStatus', p.verification_status) order by p.name)
      from matchbrief.providers p where p.verification_status = 'verified'
    ), '[]'::jsonb),
    'abuseReports', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'reason', a.reason, 'targetType', a.target_type, 'targetId', a.target_id, 'details', a.details, 'status', a.status, 'createdAt', a.created_at) order by a.created_at desc)
      from matchbrief.abuse_reports a
    ), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'projectTitle', r.project_title, 'category', r.category, 'budgetBand', r.budget_band, 'status', r.status, 'createdAt', r.created_at) order by r.created_at desc)
      from matchbrief.buyer_requests r
    ), '[]'::jsonb),
    'auditLog', coalesce((
      select jsonb_agg(jsonb_build_object('action', l.action, 'targetType', l.target_type, 'targetId', l.target_id, 'detail', l.detail, 'createdAt', l.created_at) order by l.created_at desc)
      from (select * from matchbrief.audit_log order by created_at desc limit 100) l
    ), '[]'::jsonb),
    'admin', jsonb_build_object('id', v_uid)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function matchbrief.admin_contact_messages()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_admin();
  v_messages jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'name', m.name,
    'email', m.email,
    'topic', m.topic,
    'message', m.message,
    'status', m.status,
    'createdAt', m.created_at,
    'resolvedAt', m.resolved_at
  ) order by m.created_at desc), '[]'::jsonb)
  into v_messages
  from (
    select * from matchbrief.contact_messages
    order by case status when 'new' then 0 when 'reviewing' then 1 else 2 end, created_at desc
    limit 100
  ) m;
  return v_messages;
end;
$$;

create or replace function matchbrief.admin_resolve_contact_message(p_message_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_admin();
  v_message matchbrief.contact_messages%rowtype;
begin
  if p_status is null or p_status not in ('new', 'reviewing', 'resolved') then
    perform matchbrief.raise_app('VALIDATION', 'Choose a valid support message status.');
  end if;
  update matchbrief.contact_messages
    set status = p_status,
        resolved_at = case when p_status = 'resolved' then now() else null end,
        resolved_by = case when p_status = 'resolved' then v_uid else null end
    where id = p_message_id
    returning * into v_message;
  if v_message.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'The support message was not found.');
  end if;
  perform matchbrief.write_audit(
    'contact_message.status_changed', v_uid, 'contact_message', p_message_id::text, p_status
  );
  return jsonb_build_object('ok', true, 'id', v_message.id, 'status', v_message.status);
end;
$$;

create or replace function matchbrief.admin_set_provider_status(p_provider_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_admin();
  v_provider matchbrief.providers%rowtype;
begin
  if p_status not in ('pending', 'verified', 'suspended') then
    perform matchbrief.raise_app('VALIDATION', 'Choose a valid status.');
  end if;
  update matchbrief.providers set
    verification_status = p_status,
    verified_at = case when p_status = 'verified' then now() else verified_at end,
    published_at = case when p_status = 'verified' then now() else published_at end
  where id = p_provider_id
  returning * into v_provider;
  if v_provider.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'Provider not found.');
  end if;
  perform matchbrief.write_audit('admin.provider_status', v_uid, 'provider', p_provider_id::text, p_status);
  return jsonb_build_object('ok', true, 'provider', jsonb_build_object(
    'id', v_provider.id, 'name', v_provider.name, 'tagline', v_provider.tagline,
    'categories', to_jsonb(v_provider.categories), 'verificationStatus', v_provider.verification_status
  ));
end;
$$;

create or replace function matchbrief.admin_resolve_abuse(p_report_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_admin();
  v_report matchbrief.abuse_reports%rowtype;
begin
  if p_status not in ('open', 'reviewing', 'resolved', 'dismissed') then
    perform matchbrief.raise_app('VALIDATION', 'Choose a valid report status.');
  end if;
  update matchbrief.abuse_reports set status = p_status where id = p_report_id returning * into v_report;
  if v_report.id is null then
    perform matchbrief.raise_app('NOT_FOUND', 'Report not found.');
  end if;
  perform matchbrief.write_audit('admin.abuse_status', v_uid, 'abuse_report', p_report_id::text, p_status);
  return jsonb_build_object('ok', true, 'report', jsonb_build_object('id', v_report.id, 'status', v_report.status));
end;
$$;

-- ---------------------------------------------------------------------------
-- Exports and deletion
-- ---------------------------------------------------------------------------

create or replace function matchbrief.export_my_data()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_audit jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'action', action, 'targetType', target_type, 'targetId', target_id,
    'detail', detail, 'createdAt', created_at
  ) order by created_at desc), '[]'::jsonb)
  into v_audit
  from matchbrief.audit_log where actor_user_id = v_uid;

  return jsonb_build_object(
    'exportedAt', now(),
    'account', matchbrief.current_profile(),
    'requests', matchbrief.buyer_requests(),
    'intros', matchbrief.buyer_intros(),
    'opportunities', matchbrief.provider_opportunities_feed(),
    'providerProfile', matchbrief.provider_profile(),
    'contactMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', c.name, 'email', c.email, 'topic', c.topic,
        'message', c.message, 'status', c.status, 'createdAt', c.created_at
      ) order by c.created_at desc)
      from matchbrief.contact_messages c where c.sender_user_id = v_uid
    ), '[]'::jsonb),
    'auditEvents', v_audit
  );
end;
$$;

create or replace function matchbrief.delete_my_data()
returns jsonb
language plpgsql
security definer
set search_path = matchbrief, pg_temp
as $$
declare
  v_uid text := matchbrief.require_user();
  v_requests integer := 0;
  v_providers integer := 0;
  v_opportunities integer := 0;
  v_intros integer := 0;
  v_abuse_reports integer := 0;
  v_rate_limits integer := 0;
  v_audit_events integer := 0;
  v_profiles integer := 0;
  v_contact_messages integer := 0;
begin
  -- Participant rows first so the caller's consent records disappear even if a
  -- future foreign key stops cascading.
  delete from matchbrief.intro_shares
  where buyer_user_id = v_uid or provider_user_id = v_uid;
  delete from matchbrief.intro_requests
  where buyer_user_id = v_uid or provider_user_id = v_uid;
  get diagnostics v_intros = row_count;

  delete from matchbrief.buyer_requests where buyer_user_id = v_uid;
  get diagnostics v_requests = row_count;
  delete from matchbrief.provider_opportunities where provider_user_id = v_uid;
  get diagnostics v_opportunities = row_count;
  delete from matchbrief.providers where owner_user_id = v_uid;
  get diagnostics v_providers = row_count;
  delete from matchbrief.memberships where provider_user_id = v_uid;
  delete from matchbrief.abuse_reports where reporter_user_id = v_uid;
  get diagnostics v_abuse_reports = row_count;

  delete from matchbrief.contact_messages where sender_user_id = v_uid;
  get diagnostics v_contact_messages = row_count;

  delete from matchbrief.rate_limits
  where key in ('buyer_request:' || v_uid, 'intro:' || v_uid, 'abuse:' || v_uid);
  get diagnostics v_rate_limits = row_count;

  delete from matchbrief.profiles where user_id = v_uid;
  get diagnostics v_profiles = row_count;

  -- Remove the link between the account and its prior audit events. Keep only
  -- the minimal fact that deletion occurred, without retaining a user id.
  update matchbrief.audit_log
    set actor_user_id = null,
        target_id = case when target_type = 'user' and target_id = v_uid then null else target_id end
    where actor_user_id = v_uid
       or (target_type = 'user' and target_id = v_uid);
  get diagnostics v_audit_events = row_count;
  perform matchbrief.write_audit('account.data_deleted', null, 'account', null,
    v_requests || ' briefs, ' || v_providers || ' provider profiles');

  return jsonb_build_object(
    'ok', true,
    'deletedRequests', v_requests,
    'deletedProviders', v_providers,
    'deletedOpportunities', v_opportunities,
    'deletedIntros', v_intros,
    'deletedAbuseReports', v_abuse_reports,
    'deletedContactMessages', v_contact_messages,
    'deletedRateLimits', v_rate_limits,
    'deletedAuditEvents', v_audit_events,
    'deletedProfile', v_profiles > 0
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security: default deny for client roles
-- ---------------------------------------------------------------------------

alter table matchbrief.profiles enable row level security;
alter table matchbrief.providers enable row level security;
alter table matchbrief.buyer_requests enable row level security;
alter table matchbrief.request_contacts enable row level security;
alter table matchbrief.matches enable row level security;
alter table matchbrief.provider_opportunities enable row level security;
alter table matchbrief.intro_requests enable row level security;
alter table matchbrief.intro_shares enable row level security;
alter table matchbrief.memberships enable row level security;
alter table matchbrief.abuse_reports enable row level security;
alter table matchbrief.contact_messages enable row level security;
alter table matchbrief.audit_log enable row level security;
alter table matchbrief.rate_limits enable row level security;

drop policy if exists profiles_select_own on matchbrief.profiles;
create policy profiles_select_own on matchbrief.profiles
  for select to authenticated
  using (user_id = (select auth.user_id()));

drop policy if exists providers_select_own on matchbrief.providers;
create policy providers_select_own on matchbrief.providers
  for select to authenticated
  using (owner_user_id = (select auth.user_id()));

drop policy if exists buyer_requests_select_own on matchbrief.buyer_requests;
create policy buyer_requests_select_own on matchbrief.buyer_requests
  for select to authenticated
  using (buyer_user_id = (select auth.user_id()));

drop policy if exists request_contacts_select_own on matchbrief.request_contacts;
create policy request_contacts_select_own on matchbrief.request_contacts
  for select to authenticated
  using (buyer_user_id = (select auth.user_id()));

drop policy if exists matches_select_own on matchbrief.matches;
create policy matches_select_own on matchbrief.matches
  for select to authenticated
  using (buyer_user_id = (select auth.user_id()));

drop policy if exists opportunities_select_own on matchbrief.provider_opportunities;
create policy opportunities_select_own on matchbrief.provider_opportunities
  for select to authenticated
  using (provider_user_id = (select auth.user_id()));

drop policy if exists intro_requests_select_participant on matchbrief.intro_requests;
create policy intro_requests_select_participant on matchbrief.intro_requests
  for select to authenticated
  using (buyer_user_id = (select auth.user_id()) or provider_user_id = (select auth.user_id()));

drop policy if exists intro_shares_select_participant on matchbrief.intro_shares;
create policy intro_shares_select_participant on matchbrief.intro_shares
  for select to authenticated
  using (buyer_user_id = (select auth.user_id()) or provider_user_id = (select auth.user_id()));

drop policy if exists memberships_select_own on matchbrief.memberships;
create policy memberships_select_own on matchbrief.memberships
  for select to authenticated
  using (provider_user_id = (select auth.user_id()));

drop policy if exists abuse_reports_select_own on matchbrief.abuse_reports;
create policy abuse_reports_select_own on matchbrief.abuse_reports
  for select to authenticated
  using (reporter_user_id = (select auth.user_id()));

-- ---------------------------------------------------------------------------
-- Grants: no client write path, no client access to audit/rate limits
-- ---------------------------------------------------------------------------

revoke all on schema matchbrief from public;
grant usage on schema matchbrief to anon, authenticated;

revoke all on all tables in schema matchbrief from public, anon, authenticated;
grant select on matchbrief.profiles to authenticated;
grant select on matchbrief.providers to authenticated;
grant select on matchbrief.buyer_requests to authenticated;
grant select on matchbrief.request_contacts to authenticated;
grant select on matchbrief.matches to authenticated;
grant select on matchbrief.provider_opportunities to authenticated;
grant select on matchbrief.memberships to authenticated;
grant select on matchbrief.intro_shares to authenticated;
grant select on matchbrief.abuse_reports to authenticated;
grant select (id, opportunity_id, request_id, provider_user_id, status, created_at, updated_at)
  on matchbrief.intro_requests to authenticated;

revoke all on all sequences in schema matchbrief from public, anon, authenticated;

revoke all on all functions in schema matchbrief from public, anon, authenticated;
alter default privileges in schema matchbrief revoke execute on functions from public;

grant execute on function matchbrief.public_provider_directory(text, text, text, text, text, text) to anon, authenticated;
grant execute on function matchbrief.public_provider_by_slug(text) to anon, authenticated;
grant execute on function matchbrief.submit_contact_message(text, text, text, text) to anon, authenticated;

grant execute on function matchbrief.upsert_profile(text, text) to authenticated;
grant execute on function matchbrief.current_profile() to authenticated;
grant execute on function matchbrief.provider_profile() to authenticated;
grant execute on function matchbrief.submit_provider_profile(jsonb) to authenticated;
grant execute on function matchbrief.create_buyer_request(jsonb, jsonb, jsonb) to authenticated;
grant execute on function matchbrief.buyer_requests() to authenticated;
grant execute on function matchbrief.buyer_intros() to authenticated;
grant execute on function matchbrief.provider_opportunities_feed() to authenticated;
grant execute on function matchbrief.provider_membership() to authenticated;
grant execute on function matchbrief.express_interest(uuid) to authenticated;
grant execute on function matchbrief.approve_intro(uuid) to authenticated;
grant execute on function matchbrief.decline_intro(uuid) to authenticated;
grant execute on function matchbrief.submit_abuse_report(text, text, text, text, text) to authenticated;
grant execute on function matchbrief.admin_dashboard() to authenticated;
grant execute on function matchbrief.admin_contact_messages() to authenticated;
grant execute on function matchbrief.admin_resolve_contact_message(uuid, text) to authenticated;
grant execute on function matchbrief.admin_set_provider_status(uuid, text) to authenticated;
grant execute on function matchbrief.admin_resolve_abuse(uuid, text) to authenticated;
grant execute on function matchbrief.export_my_data() to authenticated;
grant execute on function matchbrief.delete_my_data() to authenticated;
