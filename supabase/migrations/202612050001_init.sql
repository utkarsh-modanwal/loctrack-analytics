create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.visitors (
  visitor_id uuid primary key,
  user_id uuid references auth.users(id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  device_category text,
  browser text,
  operating_system text,
  screen_resolution text,
  language text,
  timezone text,
  country text,
  region text,
  city text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.sessions (
  id uuid primary key,
  visitor_id uuid not null references public.visitors(visitor_id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  started_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  current_page_url text,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.sessions add column if not exists current_page_url text;

create table if not exists public.page_views (
  id uuid primary key default gen_random_uuid(),
  visitor_id uuid not null references public.visitors(visitor_id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  url text not null,
  title text,
  referrer text,
  viewed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.analytics_events (
  id uuid primary key default gen_random_uuid(),
  visitor_id uuid not null references public.visitors(visitor_id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  event_name text not null,
  event_data jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.consent_records (
  id uuid primary key default gen_random_uuid(),
  visitor_id uuid not null references public.visitors(visitor_id) on delete cascade,
  consent_status text not null check (consent_status in ('granted', 'denied', 'withdrawn')),
  policy_version text not null default '1',
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (visitor_id)
);

create index if not exists visitors_last_seen_idx on public.visitors(last_seen_at desc);
create index if not exists visitors_user_id_idx on public.visitors(user_id) where user_id is not null;
create index if not exists sessions_started_at_idx on public.sessions(started_at desc);
create index if not exists sessions_last_activity_idx on public.sessions(last_activity_at desc) where ended_at is null;
create index if not exists sessions_visitor_id_idx on public.sessions(visitor_id, started_at desc);
create index if not exists page_views_viewed_at_idx on public.page_views(viewed_at desc);
create index if not exists page_views_visitor_id_idx on public.page_views(visitor_id, viewed_at desc);
create index if not exists page_views_session_id_idx on public.page_views(session_id);
create index if not exists page_views_url_idx on public.page_views(url);
create index if not exists analytics_events_occurred_at_idx on public.analytics_events(occurred_at desc);
create index if not exists analytics_events_visitor_id_idx on public.analytics_events(visitor_id, occurred_at desc);
create index if not exists analytics_events_session_id_idx on public.analytics_events(session_id);
create index if not exists consent_records_visitor_id_idx on public.consent_records(visitor_id);

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at before update on public.profiles
for each row execute function public.set_updated_at();
create trigger visitors_set_updated_at before update on public.visitors
for each row execute function public.set_updated_at();
create trigger sessions_set_updated_at before update on public.sessions
for each row execute function public.set_updated_at();

create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'admin'
  );
$$;

alter table public.profiles enable row level security;
alter table public.visitors enable row level security;
alter table public.sessions enable row level security;
alter table public.page_views enable row level security;
alter table public.analytics_events enable row level security;
alter table public.consent_records enable row level security;

create policy "Profiles can be read by owner or admin" on public.profiles
for select to authenticated using (id = (select auth.uid()) or (select public.is_admin()));
create policy "Admins can update profiles" on public.profiles
for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "Admins can read visitors" on public.visitors
for select to authenticated using ((select public.is_admin()));
create policy "Admins can read sessions" on public.sessions
for select to authenticated using ((select public.is_admin()));
create policy "Admins can read page views" on public.page_views
for select to authenticated using ((select public.is_admin()));
create policy "Admins can read analytics events" on public.analytics_events
for select to authenticated using ((select public.is_admin()));
create policy "Admins can read consent records" on public.consent_records
for select to authenticated using ((select public.is_admin()));

revoke all on public.visitors, public.sessions, public.page_views, public.analytics_events, public.consent_records from anon, authenticated;
grant select on public.visitors, public.sessions, public.page_views, public.analytics_events, public.consent_records to authenticated;
revoke all on public.profiles from anon, authenticated;
grant select, update on public.profiles to authenticated;

create table if not exists public.tracking_rate_limits (
  key_hash text primary key,
  window_started_at timestamptz not null,
  request_count integer not null default 1
);
create index if not exists tracking_rate_limits_window_idx on public.tracking_rate_limits(window_started_at);
alter table public.tracking_rate_limits enable row level security;
revoke all on public.tracking_rate_limits from anon, authenticated;
grant all on public.visitors, public.sessions, public.page_views, public.analytics_events, public.consent_records, public.tracking_rate_limits to service_role;

create or replace function public.consume_tracking_rate_limit(p_key_hash text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  allowed boolean;
begin
  delete from public.tracking_rate_limits where window_started_at < now() - interval '2 hours';
  insert into public.tracking_rate_limits(key_hash, window_started_at, request_count)
  values (p_key_hash, now(), 1)
  on conflict (key_hash) do update
  set request_count = case
        when public.tracking_rate_limits.window_started_at < now() - interval '1 minute' then 1
        else public.tracking_rate_limits.request_count + 1
      end,
      window_started_at = case
        when public.tracking_rate_limits.window_started_at < now() - interval '1 minute' then now()
        else public.tracking_rate_limits.window_started_at
      end
  returning request_count <= 120 into allowed;
  return allowed;
end;
$$;
revoke all on function public.consume_tracking_rate_limit(text) from public, anon, authenticated;
grant execute on function public.consume_tracking_rate_limit(text) to service_role;

create or replace function public.analytics_summary(p_since timestamptz, p_until timestamptz)
returns table(total_sessions bigint, unique_visitors bigint, total_page_views bigint, new_visitors bigint, returning_visitors bigint, avg_session_seconds numeric)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  with selected_visitors as (
    select v.visitor_id,
      (select count(*) from public.sessions s where s.visitor_id = v.visitor_id and s.started_at >= p_since and s.started_at < p_until) as period_sessions
    from public.visitors v
    where v.first_seen_at < p_until and exists (
      select 1 from public.sessions s where s.visitor_id = v.visitor_id and s.started_at >= p_since and s.started_at < p_until
    )
  ),
  session_metrics as (
    select count(*) as total,
      avg(extract(epoch from (coalesce(s.ended_at, s.last_activity_at) - s.started_at))) as avg_seconds
    from public.sessions s where s.started_at >= p_since and s.started_at < p_until
  )
  select sm.total,
    count(sv.visitor_id),
    (select count(*) from public.page_views pv where pv.viewed_at >= p_since and pv.viewed_at < p_until),
    count(*) filter (where sv.first_seen = true),
    count(*) filter (where sv.first_seen = false),
    sm.avg_seconds
  from session_metrics sm
  left join (
    select selected_visitors.visitor_id,
      not exists(select 1 from public.sessions earlier where earlier.visitor_id = selected_visitors.visitor_id and earlier.started_at < p_since) as first_seen
    from selected_visitors
  ) sv on true
  group by sm.total, sm.avg_seconds;
end;
$$;
revoke all on function public.analytics_summary(timestamptz, timestamptz) from public, anon;
grant execute on function public.analytics_summary(timestamptz, timestamptz) to authenticated;

create or replace function public.analytics_breakdown(p_dimension text, p_since timestamptz, p_until timestamptz)
returns table(name text, value bigint)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_dimension not in ('device', 'browser', 'operating_system', 'country') then
    raise exception 'Unsupported breakdown dimension' using errcode = '22023';
  end if;
  return query
  select case p_dimension
      when 'device' then coalesce(v.device_category, 'Unknown')
      when 'browser' then coalesce(v.browser, 'Unknown')
      when 'operating_system' then coalesce(v.operating_system, 'Unknown')
      else coalesce(v.country, 'Unknown')
    end as name,
    count(*)::bigint as value
  from public.visitors v
  where v.last_seen_at >= p_since and v.last_seen_at < p_until
    and (p_dimension <> 'country' or v.country is not null)
  group by 1
  order by 2 desc;
end;
$$;
revoke all on function public.analytics_breakdown(text, timestamptz, timestamptz) from public, anon;
grant execute on function public.analytics_breakdown(text, timestamptz, timestamptz) to authenticated;

create or replace function public.analytics_live_summary()
returns table(active_visitors bigint, active_sessions bigint)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  select count(distinct s.visitor_id)::bigint, count(*)::bigint
  from public.sessions s
  where s.ended_at is null and s.last_activity_at >= now() - interval '30 minutes';
end;
$$;
revoke all on function public.analytics_live_summary() from public, anon;
grant execute on function public.analytics_live_summary() to authenticated;

create or replace function public.analytics_timeseries(p_since timestamptz, p_until timestamptz, p_granularity text)
returns table(bucket_start date, visitors bigint, page_views bigint)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_granularity not in ('day', 'week', 'month') then
    raise exception 'Unsupported time-series granularity' using errcode = '22023';
  end if;
  return query
  select date_trunc(p_granularity, pv.viewed_at)::date,
    count(distinct pv.visitor_id)::bigint,
    count(*)::bigint
  from public.page_views pv
  where pv.viewed_at >= p_since and pv.viewed_at < p_until
  group by 1
  order by 1;
end;
$$;
revoke all on function public.analytics_timeseries(timestamptz, timestamptz, text) from public, anon;
grant execute on function public.analytics_timeseries(timestamptz, timestamptz, text) to authenticated;

create or replace function public.analytics_top_pages(p_since timestamptz, p_until timestamptz)
returns table(url text, views bigint)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  select pv.url, count(*)::bigint
  from public.page_views pv
  where pv.viewed_at >= p_since and pv.viewed_at < p_until
  group by pv.url
  order by count(*) desc
  limit 6;
end;
$$;
revoke all on function public.analytics_top_pages(timestamptz, timestamptz) from public, anon;
grant execute on function public.analytics_top_pages(timestamptz, timestamptz) to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.sessions;
exception when duplicate_object or undefined_object then null;
end;
$$;
