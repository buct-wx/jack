create table if not exists calendar_cache (
  type text primary key check (type in ('earnings', 'ipos', 'splits', 'dividends')),
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);

create table if not exists news_daily (
  id text primary key,
  symbol text not null,
  published_at timestamptz,
  title text,
  link text,
  sentiment jsonb,
  pulled_date date not null default current_date
);
create index if not exists idx_news_daily_date on news_daily (pulled_date desc, published_at desc);
create index if not exists idx_news_daily_symbol on news_daily (symbol, pulled_date desc);

create table if not exists news_hot (
  pulled_date date not null,
  symbol text not null,
  code text,
  article_count int not null,
  rank int not null,
  primary key (pulled_date, symbol)
);
create index if not exists idx_news_hot_date on news_hot (pulled_date desc, rank asc);

create table if not exists praams_cache (
  ticker text primary key,
  scores jsonb not null,
  fetched_at timestamptz not null default now()
);

create table if not exists factor_beta_snapshots (
  vintage text primary key,
  as_of date not null,
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists market_state_snapshots (
  asof date primary key,
  payload jsonb not null,
  freshness jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists ticker_card_snapshots (
  ticker text primary key,
  asof date not null,
  snapshot jsonb not null,
  freshness jsonb not null default '{}'::jsonb,
  source_status jsonb not null default '{}'::jsonb,
  missing_sources text[] not null default '{}',
  partial_data boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists idx_ticker_card_snapshots_asof on ticker_card_snapshots (asof desc);

create table if not exists model_runs (
  id bigint generated always as identity primary key,
  model_name text not null,
  cadence text not null check (cadence in ('daily', 'monthly', 'adhoc')),
  status text not null check (status in ('running', 'success', 'partial', 'failed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  details jsonb not null default '{}'::jsonb
);
create index if not exists idx_model_runs_name_started on model_runs (model_name, started_at desc);

alter table calendar_cache enable row level security;
alter table news_daily enable row level security;
alter table news_hot enable row level security;
alter table praams_cache enable row level security;
alter table factor_beta_snapshots enable row level security;
alter table market_state_snapshots enable row level security;
alter table ticker_card_snapshots enable row level security;

drop policy if exists "public read calendar_cache" on calendar_cache;
drop policy if exists "public read news_daily" on news_daily;
drop policy if exists "public read news_hot" on news_hot;
drop policy if exists "public read praams_cache" on praams_cache;
drop policy if exists "public read factor_beta_snapshots" on factor_beta_snapshots;
drop policy if exists "public read market_state_snapshots" on market_state_snapshots;
drop policy if exists "public read ticker_card_snapshots" on ticker_card_snapshots;

create policy "public read calendar_cache" on calendar_cache for select using (true);
create policy "public read news_daily" on news_daily for select using (true);
create policy "public read news_hot" on news_hot for select using (true);
create policy "public read praams_cache" on praams_cache for select using (true);
create policy "public read factor_beta_snapshots" on factor_beta_snapshots for select using (true);
create policy "public read market_state_snapshots" on market_state_snapshots for select using (true);
create policy "public read ticker_card_snapshots" on ticker_card_snapshots for select using (true);
