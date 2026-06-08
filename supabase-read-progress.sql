begin;

-- ============================================================
-- 断点续读 + 跨设备同步阅读进度
-- ------------------------------------------------------------
-- 记录每个 (卡密, 文章) 的共享阅读进度：
--   1) max_section: 该卡密已合法拿到的最高段号（用于免节流 hydrate / 已读段直取）
--
-- 服务端只允许把 max_section 抬高，因此跨设备只能续到“该卡密已合法获取过”的范围。
-- ============================================================

create table if not exists public.card_read_progress (
  code        text not null,
  article_id  text not null,
  max_section integer not null default 0 check (max_section >= 0),
  last_visitor_id text,
  updated_at  timestamptz not null default timezone('utc', now()),
  created_at  timestamptz not null default timezone('utc', now()),
  primary key (code, article_id)
);

create index if not exists idx_card_read_progress_lookup
  on public.card_read_progress(code, article_id);

alter table public.card_read_progress enable row level security;
revoke all on public.card_read_progress from anon, authenticated;

comment on table public.card_read_progress is '跨设备断点续读：每个(卡密,文章)共享的合法已读最高段号';

create or replace function public.record_card_read_progress_v1(
  p_code text,
  p_article_id text,
  p_visitor_id text,
  p_max_section integer
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.card_read_progress (
    code,
    article_id,
    max_section,
    last_visitor_id,
    updated_at
  )
  values (
    p_code,
    p_article_id,
    greatest(coalesce(p_max_section, 0), 0),
    nullif(p_visitor_id, ''),
    timezone('utc', now())
  )
  on conflict (code, article_id) do update
    set max_section = greatest(public.card_read_progress.max_section, excluded.max_section),
        last_visitor_id = coalesce(excluded.last_visitor_id, public.card_read_progress.last_visitor_id),
        updated_at  = timezone('utc', now());
$$;

commit;
