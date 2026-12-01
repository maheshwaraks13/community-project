-- ============================================================================
-- Rainwater Harvesting Planner — Supabase Schema, RLS, Triggers & Rate Limits
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. PROFILES (1:1 with auth.users, stores onboarding & default site inputs)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  city text,
  lat double precision,
  lon double precision,
  roof_area numeric check (roof_area is null or (roof_area >= 10 and roof_area <= 5000)),
  roof_type text,
  persons integer check (persons is null or (persons >= 1 and persons <= 500)),
  soil_type text,
  gw_depth numeric check (gw_depth is null or (gw_depth >= 1 and gw_depth <= 80)),
  onboarded boolean not null default false,
  updated_at timestamptz not null default now()
);

-- 2. ASSESSMENTS (saved rainwater feasibility runs)
create table if not exists public.assessments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  inputs jsonb not null,
  summary jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_assessments_user_created
  on public.assessments (user_id, created_at desc);

-- 3. ERROR LOGS (client-side error telemetry, insert-only)
create table if not exists public.error_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  message text not null,
  stack text,
  url text,
  created_at timestamptz not null default now()
);

-- 4. RATE LIMITS (service-role only via SECURITY DEFINER RPC)
create table if not exists public.rate_limits (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_rate_limits_lookup
  on public.rate_limits (user_id, action, created_at desc);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- All user policies use (select auth.uid()) for optimal query-plan caching.
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.assessments enable row level security;
alter table public.error_logs enable row level security;
alter table public.rate_limits enable row level security;

-- PROFILES policies
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "profiles_delete_own"
  on public.profiles for delete
  to authenticated
  using ((select auth.uid()) = id);

-- ASSESSMENTS policies
create policy "assessments_select_own"
  on public.assessments for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "assessments_insert_own"
  on public.assessments for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "assessments_update_own"
  on public.assessments for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "assessments_delete_own"
  on public.assessments for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- ERROR_LOGS policies (insert only; no select/update/delete for users)
create policy "error_logs_insert_only"
  on public.error_logs for insert
  to anon, authenticated
  with check (user_id is null or (select auth.uid()) = user_id);

-- RATE_LIMITS: RLS enabled with NO policies -> accessible only via service role.

-- ============================================================================
-- RATE LIMITING: 30 saved assessments per user per hour (DB trigger)
-- ============================================================================

create or replace function public.enforce_assessments_hourly_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  recent_count integer;
begin
  select count(*)
    into recent_count
    from public.assessments
   where user_id = new.user_id
     and created_at >= now() - interval '1 hour';

  if recent_count >= 30 then
    raise exception 'Rate limit exceeded: maximum 30 saved assessments per hour'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_assessments_hourly_limit on public.assessments;
create trigger trg_assessments_hourly_limit
  before insert on public.assessments
  for each row
  execute function public.enforce_assessments_hourly_limit();

-- ============================================================================
-- RATE LIMITING: Generic sliding-window check for Edge Functions (service role)
-- ============================================================================

create or replace function public.check_rate_limit(
  p_user_id uuid,
  p_action text,
  p_max_count integer default 20,
  p_window_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cutoff timestamptz := now() - make_interval(secs => p_window_seconds);
  v_count integer;
begin
  delete from public.rate_limits
   where user_id = p_user_id
     and action = p_action
     and created_at < v_cutoff;

  select count(*)
    into v_count
    from public.rate_limits
   where user_id = p_user_id
     and action = p_action
     and created_at >= v_cutoff;

  if v_count >= p_max_count then
    return false;
  end if;

  insert into public.rate_limits (user_id, action)
  values (p_user_id, p_action);

  return true;
end;
$$;

revoke all on function public.check_rate_limit(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(uuid, text, integer, integer) to service_role;
