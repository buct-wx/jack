-- 会话并发 / "挤下线" 逻辑（按 IP 计，存 active_sessions 表）。
-- ⚠️ 这两个函数原本只建在 Supabase 数据库里、仓库没有源码；2026-05-27 把当前版本存档于此，便于交接/重建。
-- 调用链：verify_card_v2 → verify_card（输卡密时校验+登记会话）；check_session_v2 → check_session（区分被挤/超时）。
--
-- 关键策略：
--   verify_card 第 3 步「并发会话检查」：同一卡密**最多 5 个并发会话**（按 IP），第 6 个进来时挤掉最久未活动的那个。
--     —— 2026-05-27 从 3 改为 5（允许买家多设备 / 分享给少量朋友，减少正版用户被踢）。
--   注意：当前正文加载走的是自包含的 24h 会话 token（handleSection 只验 token，不查 active_sessions），
--         所以这个并发上限实际很少真把"正在读的人"踢掉；check_session 的"挤下线"也只在不带 token 的轮询路径才会触发。
--   active_sessions 行在 last_active 超 5 分钟（verify_card 清理）后失效。
--
-- 在 Supabase SQL Editor 运行可重建/调整（改并发数就改 verify_card 里 `v_active_count >= 5` 那个 5）。

CREATE OR REPLACE FUNCTION public.verify_card(p_code text, p_article_id text, p_ip text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_card RECORD;
  v_blocked RECORD;
  v_fail_count INT;
  v_clean_code TEXT;
  v_active_count INT;
  v_session_exists BOOLEAN;
BEGIN
  v_clean_code := UPPER(TRIM(p_code));

  -- 第 1 步：黑名单检查（频率限制）
  IF p_ip IS NOT NULL THEN
    SELECT * INTO v_blocked FROM blocked_ips WHERE ip = p_ip;
    IF v_blocked IS NOT NULL AND v_blocked.unblock_at > now() THEN
      RETURN json_build_object('valid', false, 'disabled', false, 'blocked', true, 'message', '⛔ 尝试次数过多，请 1 小时后再试');
    END IF;
    IF v_blocked IS NOT NULL AND v_blocked.unblock_at <= now() THEN
      DELETE FROM blocked_ips WHERE ip = p_ip;
    END IF;
  END IF;

  -- 第 2 步：查卡密
  SELECT code, disabled INTO v_card
  FROM cards WHERE code = v_clean_code AND article_id = p_article_id LIMIT 1;

  IF v_card IS NULL THEN
    IF p_ip IS NOT NULL THEN
      INSERT INTO failed_attempts (ip, attempted_code) VALUES (p_ip, v_clean_code);
      SELECT COUNT(*) INTO v_fail_count FROM failed_attempts
      WHERE ip = p_ip AND created_at > now() - interval '5 minutes';
      IF v_fail_count >= 10 THEN
        INSERT INTO blocked_ips (ip, unblock_at, fail_count)
        VALUES (p_ip, now() + interval '1 hour', v_fail_count)
        ON CONFLICT (ip) DO UPDATE SET unblock_at = now() + interval '1 hour', fail_count = v_fail_count, blocked_at = now();
        RETURN json_build_object('valid', false, 'disabled', false, 'blocked', true, 'message', '⛔ 尝试次数过多，请 1 小时后再试');
      END IF;
    END IF;
    RETURN json_build_object('valid', false, 'disabled', false, 'message', '卡密无效');
  END IF;

  IF v_card.disabled THEN
    RETURN json_build_object('valid', false, 'disabled', true, 'message', '此卡密已被停用');
  END IF;

  -- 第 3 步：并发会话检查（最多 5 个并发，按 IP）
  IF p_ip IS NOT NULL THEN
    DELETE FROM active_sessions WHERE code = v_clean_code AND last_active < now() - interval '5 minutes';

    SELECT EXISTS(SELECT 1 FROM active_sessions WHERE code = v_clean_code AND ip = p_ip) INTO v_session_exists;

    IF v_session_exists THEN
      UPDATE active_sessions SET last_active = now() WHERE code = v_clean_code AND ip = p_ip;
    ELSE
      SELECT COUNT(*) INTO v_active_count FROM active_sessions WHERE code = v_clean_code;
      -- 并发上限：最多 5 个（按 IP）。第 6 个进来时挤掉最久未活动的那个。
      IF v_active_count >= 5 THEN
        DELETE FROM active_sessions
        WHERE id = (SELECT id FROM active_sessions WHERE code = v_clean_code ORDER BY last_active ASC LIMIT 1);
      END IF;
      INSERT INTO active_sessions (code, ip, last_active) VALUES (v_clean_code, p_ip, now())
      ON CONFLICT (code, ip) DO UPDATE SET last_active = now();
    END IF;
  END IF;

  IF p_ip IS NOT NULL THEN
    DELETE FROM failed_attempts WHERE ip = p_ip;
  END IF;

  RETURN json_build_object('valid', true, 'disabled', false, 'message', 'OK');
END;
$function$;

-- check_session：判定某 IP 是「被挤下线(kicked)」还是「超时(expired)」。仅在不带 token 的轮询路径调用。
CREATE OR REPLACE FUNCTION public.check_session(p_code text, p_article_id text, p_ip text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_card RECORD;
  v_in_session BOOLEAN;
  v_clean_code TEXT;
  v_others_online INT;
BEGIN
  v_clean_code := UPPER(TRIM(p_code));

  SELECT code, disabled INTO v_card FROM cards WHERE code = v_clean_code AND article_id = p_article_id LIMIT 1;
  IF v_card IS NULL THEN
    RETURN json_build_object('valid', false, 'disabled', false, 'kicked', false, 'expired', false, 'message', '卡密无效');
  END IF;
  IF v_card.disabled THEN
    RETURN json_build_object('valid', false, 'disabled', true, 'kicked', false, 'expired', false, 'message', '此卡密已被停用');
  END IF;
  IF p_ip IS NULL THEN
    RETURN json_build_object('valid', true, 'disabled', false, 'kicked', false, 'expired', false);
  END IF;

  DELETE FROM active_sessions WHERE code = v_clean_code AND last_active < now() - interval '40 minutes';

  SELECT EXISTS(SELECT 1 FROM active_sessions WHERE code = v_clean_code AND ip = p_ip) INTO v_in_session;
  IF v_in_session THEN
    UPDATE active_sessions SET last_active = now() WHERE code = v_clean_code AND ip = p_ip;
    RETURN json_build_object('valid', true, 'disabled', false, 'kicked', false, 'expired', false);
  END IF;

  SELECT COUNT(*) INTO v_others_online FROM active_sessions WHERE code = v_clean_code AND ip != p_ip;
  IF v_others_online > 0 THEN
    RETURN json_build_object('valid', false, 'disabled', false, 'kicked', true, 'expired', false, 'message', '⛔ 此卡密被其他设备登录，您已被挤下线');
  ELSE
    RETURN json_build_object('valid', false, 'disabled', false, 'kicked', false, 'expired', true, 'message', '⏱ 登录已过期，请重新输入卡密');
  END IF;
END;
$function$;
