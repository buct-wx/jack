begin;

create table if not exists public.app_runtime_flags (
  key text primary key,
  enabled boolean not null default false,
  updated_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_app_runtime_flags_enabled
  on public.app_runtime_flags(enabled);

alter table public.app_runtime_flags enable row level security;
revoke all on public.app_runtime_flags from anon, authenticated;

comment on table public.app_runtime_flags is '运行时后台开关，例如是否为所有用户直接全文加载';

insert into public.app_runtime_flags (key, enabled)
values ('full_content_all_users', false)
on conflict (key) do nothing;

commit;
