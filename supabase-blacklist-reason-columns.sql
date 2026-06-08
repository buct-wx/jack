-- 给黑名单两表加结构化封禁字段，便于在 Supabase 表里直接扫读、审计是否误伤。
-- 安全：纯加列（add column if not exists），不改任何现有行；旧行的新列为 NULL。
-- 在 Supabase 控制台 → SQL Editor 运行即可。
--
-- 字段语义：
--   hit_type        命中类型（首次封禁，冻结）           如：卡密风险封禁命中 / IP黑名单命中
--   block_rule      命中规则码（首次，冻结）             如：card_disabled / browser_headers / ua_blacklist / referer / reserved_path / ip_cascade / device_cascade
--   trigger_desc    触发原因（首次，人话，冻结）
--   block_code      首次封禁时的卡密（冻结）
--   codes_used      该 IP/设备累计用过的不同卡密清单（每次去重追加）—— 多张=多卡盗卖信号
--   article_id      文章标识（首次，冻结）
--   hit_target      命中对象（联动时具体命中的 IP/设备码，首次，冻结）
--   root_rule       源头封禁规则（联动时带过来的最初规则，首次，冻结）
--   trigger_count   累计触发次数（每次 +1）
--   last_trigger_at 最近一次触发时间（每次更新）
-- reason 列保留：存"首次完整说明"。每次使用的完整时间线流水在 risk_events 表（不丢、不覆盖）。

begin;

alter table public.device_blacklist
  add column if not exists hit_type        text,
  add column if not exists block_rule      text,
  add column if not exists trigger_desc    text,
  add column if not exists block_code      text,
  add column if not exists codes_used      text,
  add column if not exists article_id      text,
  add column if not exists hit_target      text,
  add column if not exists root_rule       text,
  add column if not exists trigger_count   integer not null default 1,
  add column if not exists last_trigger_at timestamptz;

alter table public.ip_blacklist
  add column if not exists hit_type        text,
  add column if not exists block_rule      text,
  add column if not exists trigger_desc    text,
  add column if not exists block_code      text,
  add column if not exists codes_used      text,
  add column if not exists article_id      text,
  add column if not exists hit_target      text,
  add column if not exists root_rule       text,
  add column if not exists trigger_count   integer not null default 1,
  add column if not exists last_trigger_at timestamptz;

commit;
