begin;

-- 目标：保留旧 RPC 不动，仅新增 v2 版本，兼容四个参数，并保持原处理逻辑。
--
-- 新增：
--   public.verify_card_v2(p_article_id, p_code, p_ip, p_visitor_id)
--   public.check_session_v2(p_article_id, p_code, p_ip, p_visitor_id)
--   public.verify_admin_v2(p_password, p_ip, p_visitor_id)
--
-- 设计原则：
-- 1) 旧 verify_card / check_session / verify_admin 完全不改
-- 2) v2 默认复用旧函数，保证业务判断一致
-- 3) 仅在外层增加 visitor_id 风控日志
-- 4) 若 risk_events / log_risk_event 尚未安装，也不会影响原卡密逻辑

-- ============================================================
-- 1) verify_card_v2
-- ============================================================

create or replace function public.verify_card_v2(
  p_article_id text,
  p_code text,
  p_ip text,
  p_visitor_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if p_visitor_id is not null and btrim(p_visitor_id) <> '' then
    begin
      perform public.log_risk_event(
        'verify_card_request',
        p_visitor_id,
        p_ip,
        p_article_id,
        p_code,
        0,
        'visitor_id_attached',
        jsonb_build_object('source', 'verify_card_v2')
      );
    exception
      when undefined_function then
        null;
    end;
  end if;

  v_result := public.verify_card(
    p_article_id := p_article_id,
    p_code        := p_code,
    p_ip          := p_ip
  );
  return v_result;
end;
$$;

-- ============================================================
-- 2) check_session_v2
-- ============================================================

create or replace function public.check_session_v2(
  p_article_id text,
  p_code text,
  p_ip text,
  p_visitor_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if p_visitor_id is not null and btrim(p_visitor_id) <> '' then
    begin
      perform public.log_risk_event(
        'check_session_request',
        p_visitor_id,
        p_ip,
        p_article_id,
        p_code,
        0,
        'visitor_id_attached',
        jsonb_build_object('source', 'check_session_v2')
      );
    exception
      when undefined_function then
        null;
    end;
  end if;

  v_result := public.check_session(
    p_article_id := p_article_id,
    p_code        := p_code,
    p_ip          := p_ip
  );
  return v_result;
end;
$$;

-- ============================================================
-- 3) verify_admin_v2
-- ============================================================

create or replace function public.verify_admin_v2(
  p_password text,
  p_ip text,
  p_visitor_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if p_visitor_id is not null and btrim(p_visitor_id) <> '' then
    begin
      perform public.log_risk_event(
        'verify_admin_request',
        p_visitor_id,
        p_ip,
        null,
        null,
        0,
        'visitor_id_attached',
        jsonb_build_object('source', 'verify_admin_v2')
      );
    exception
      when undefined_function then
        null;
    end;
  end if;

  v_result := public.verify_admin(
    p_password := p_password,
    p_ip       := p_ip
  );
  return v_result;
end;
$$;

commit;
