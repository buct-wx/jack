begin;

-- ============================================================
-- 卡密验证失败记录（fail_attempts_v2）
-- ------------------------------------------------------------
-- 由 get-section 在卡密校验失败时服务端写入。
-- ip = 服务端看到的 IP（与 active_sessions / 黑名单一致，可直接拿去拉黑）。
-- 后台通过 get-section 的 admin_fails action 读取（复用现有管理员密码校验，
-- 服务端用 service role 读本表）——所以本表只对服务端开放，前端无法直接读。
-- ============================================================

create table if not exists public.fail_attempts_v2 (
  id          uuid primary key default gen_random_uuid(),
  code        text,        -- 用的卡密
  ip          text,        -- 服务端 IP
  article_id  text,        -- 哪篇文章
  visitor_id  text,        -- 设备指纹
  reason      text,        -- 失败原因: card_invalid / card_disabled / card_blocked
  message     text,        -- 后端返回的提示文案
  user_agent  text,        -- 浏览器标识
  created_at  timestamptz not null default timezone('utc', now())
);

create index if not exists idx_fail_attempts_v2_code    on public.fail_attempts_v2(code);
create index if not exists idx_fail_attempts_v2_ip      on public.fail_attempts_v2(ip);
create index if not exists idx_fail_attempts_v2_created on public.fail_attempts_v2(created_at desc);

alter table public.fail_attempts_v2 enable row level security;
revoke all on public.fail_attempts_v2 from anon, authenticated;

comment on table public.fail_attempts_v2 is '卡密验证失败记录(服务端写入, ip=服务端IP, 与 active_sessions/黑名单一致)';

commit;
