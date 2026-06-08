begin;

create extension if not exists pgcrypto;

create table if not exists public.device_blacklist (
  id uuid primary key default gen_random_uuid(),
  visitor_id text not null unique,
  reason text,
  source text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.ip_blacklist (
  id uuid primary key default gen_random_uuid(),
  ip inet not null,
  reason text,
  source text,
  expires_at timestamptz not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.risk_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  visitor_id text,
  ip inet,
  article_id text,
  code text,
  risk_score integer not null default 0 check (risk_score between 0 and 100),
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_device_blacklist_visitor_id on public.device_blacklist(visitor_id);
create index if not exists idx_ip_blacklist_ip_expires_at on public.ip_blacklist(ip, expires_at desc);
create index if not exists idx_risk_events_visitor_id on public.risk_events(visitor_id);
create index if not exists idx_risk_events_ip on public.risk_events(ip);
create index if not exists idx_risk_events_code_article on public.risk_events(code, article_id);
create index if not exists idx_risk_events_created_at on public.risk_events(created_at desc);
create index if not exists idx_risk_events_event_type_created_at on public.risk_events(event_type, created_at desc);

alter table public.device_blacklist enable row level security;
alter table public.ip_blacklist enable row level security;
alter table public.risk_events enable row level security;

revoke all on public.device_blacklist from anon, authenticated;
revoke all on public.ip_blacklist from anon, authenticated;
revoke all on public.risk_events from anon, authenticated;

create or replace function public.cleanup_expired_ip_blacklist()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.ip_blacklist where expires_at <= timezone('utc', now());
$$;

create or replace function public.is_ip_blacklisted(p_ip text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.ip_blacklist
    where ip = p_ip::inet
      and expires_at > timezone('utc', now())
  );
$$;

create or replace function public.is_device_blacklisted(p_visitor_id text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.device_blacklist
    where visitor_id = p_visitor_id
  );
$$;

create or replace function public.log_risk_event(
  p_event_type text,
  p_visitor_id text default null,
  p_ip text default null,
  p_article_id text default null,
  p_code text default null,
  p_risk_score integer default 0,
  p_reason text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.risk_events (
    event_type,
    visitor_id,
    ip,
    article_id,
    code,
    risk_score,
    reason,
    metadata,
    created_at
  )
  values (
    p_event_type,
    nullif(p_visitor_id, ''),
    case when nullif(p_ip, '') is null then null else p_ip::inet end,
    nullif(p_article_id, ''),
    nullif(p_code, ''),
    greatest(0, least(coalesce(p_risk_score, 0), 100)),
    p_reason,
    coalesce(p_metadata, '{}'::jsonb),
    timezone('utc', now())
  )
  returning id into v_id;

  return v_id;
end;
$$;

create or replace view public.active_ip_blacklist as
select *
from public.ip_blacklist
where expires_at > timezone('utc', now());

comment on table public.device_blacklist is '永久设备黑名单，按 FingerprintJS visitor_id 封禁';
comment on table public.ip_blacklist is 'IP 黑名单，expires_at 到期后自动失效';
comment on table public.risk_events is '防滥用与阅读风控事件日志';

commit;
