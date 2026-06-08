begin;

-- ============================================================
-- 管理员后台登录失败记录（admin_failed_attempts_v2）
-- ------------------------------------------------------------
-- 由 get-section 在管理员密码校验失败时服务端写入。
-- ip = 服务端看到的 IP（与 active_sessions / 黑名单一致，可直接拿去拉黑）。
-- 注意：这与旧的 `admin_failed_attempts`（防爆破锁定用）并存、不冲突；
-- 本表的目的是给你一份"可直接用于拉黑的服务端 IP"的爆破尝试记录。
-- 后台通过 get-section 的 admin_login_fails action 读取（复用管理员密码校验）。
-- ============================================================

create table if not exists public.admin_failed_attempts_v2 (
  id          uuid primary key default gen_random_uuid(),
  ip          text,        -- 服务端 IP
  visitor_id  text,        -- 设备指纹
  user_agent  text,        -- 浏览器标识
  created_at  timestamptz not null default timezone('utc', now())
);

create index if not exists idx_admin_fail_v2_ip      on public.admin_failed_attempts_v2(ip);
create index if not exists idx_admin_fail_v2_created on public.admin_failed_attempts_v2(created_at desc);

alter table public.admin_failed_attempts_v2 enable row level security;
revoke all on public.admin_failed_attempts_v2 from anon, authenticated;

comment on table public.admin_failed_attempts_v2 is '管理员后台登录失败记录(服务端写入, ip=服务端IP, 可直接拉黑)';

commit;
