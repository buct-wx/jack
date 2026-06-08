// ⚠️ 蜜獾接口（Honeypot）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parse } = require('node-html-parser');
const { createClient } = require('@supabase/supabase-js');
const { createBlacklist, rootCauseBrief } = require('./blacklist');
const collectionHandlers = require('./collection');

const projectRoot = path.resolve(__dirname, '..', '..');
const defaultEnvPath = path.join(projectRoot, '.env.local');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvFile(defaultEnvPath);

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const GEETEST_CAPTCHA_ID = process.env.GEETEST_CAPTCHA_ID || '';
const GEETEST_CAPTCHA_KEY = process.env.GEETEST_CAPTCHA_KEY || '';
const GEETEST_API_BASE = process.env.GEETEST_API_URL || 'https://gcaptcha4.geetest.com';
const SHADOWBAN_SUPPORT_WECHAT = process.env.SHADOWBAN_SUPPORT_WECHAT || '';
const SHADOWBAN_SUPPORT_COPY = process.env.SHADOWBAN_SUPPORT_COPY || '如误伤请联系客服微信核验';
const SHADOWBAN_DELAY_MIN_MS = Number(process.env.SHADOWBAN_DELAY_MIN_MS || 15000);
const SHADOWBAN_DELAY_MAX_MS = Number(process.env.SHADOWBAN_DELAY_MAX_MS || 25000);
const SHADOWBAN_LOADING_TIP = '如长时间加载，请尝试切换网络或VPN刷新重试；若仍持续加载，请更换设备后尝试登录。';
const RISK_SCORE_CAPTCHA_THRESHOLD = Number(process.env.RISK_SCORE_CAPTCHA_THRESHOLD || 50);
const MAX_CODES_PER_VISITOR = Number(process.env.MAX_CODES_PER_VISITOR || 3);
const IP_BLACKLIST_TTL_DAYS = Number(process.env.IP_BLACKLIST_TTL_DAYS || 14);
const DECORATIVE_PARAGRAPH_CLASS_RE = /headline|eyebrow|vol|sub-tag|card-meta|card-tag|chart-caption|tags|disc/;

// ===== Token 签名密钥 =====
const TOKEN_SECRET = process.env.TOKEN_SECRET || 'jq_' + crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MIN || 30) * 60 * 1000; // 默认 30 分钟，可用 SESSION_TTL_MIN 覆盖
const SECTION_THROTTLE_MS = Number(process.env.SECTION_THROTTLE_MS || 30000);  // 30 秒节流 (本地可调小)
const SECTIONS_PER_BATCH = Number(process.env.SECTIONS_PER_BATCH || 5);  // 每次请求返回的段落数
const CHAIN_TOKEN_TOLERANCE_MS = 2000;   // 时钟偏移容差
const PDF_TICKET_TTL_MS = Number(process.env.PDF_TICKET_TTL_MS || 2 * 60 * 1000);
const BOOT_COOKIE_TTL_MS = Number(process.env.BOOT_COOKIE_TTL_MS || 10 * 60 * 1000);
const DEFAULT_SPECIAL_BYPASS_CODE = 'KY-JACK-8888-8888';
const SPECIAL_BYPASS_CODE = String(process.env.SPECIAL_BYPASS_CODE || DEFAULT_SPECIAL_BYPASS_CODE).trim().toUpperCase();
const BOOT_COOKIE_NAME = '__Host-jq_boot';
const BOOT_COOKIE_NAME_LOCAL = 'jq_boot';
const SESSION_COOKIE_NAME = '__Host-jq_sid';
const SESSION_COOKIE_NAME_LOCAL = 'jq_sid';
const EXPORT_COOKIE_NAME = '__Host-jq_xid';
const EXPORT_COOKIE_NAME_LOCAL = 'jq_xid';
const ALLOWED_REFERER_HOSTS = new Set([
  'jackalquant.com',
  'www.jackalquant.com',
  'graceful-snickerdoodle-1c68e8.netlify.app',
]);

const RESERVED_PATHS = new Set([
  // 唯一渠道可以直接快速获取全文内容
  '/.netlify/functions/get-article-full',
  '/.netlify/functions/admin-export',
  '/api/raw-content',
  '/api/v2/article/dump',
]);

// ===== 废弃路径 =====
const DEPRECATED_PATHS = new Set([
  '/.netlify/functions/get-article',
]);

// ===== UA 黑名单 =====
const UA_BLACKLIST_RE = /curl|wget|python-requests|python-httpx|go-http-client|java\/|httpie|postmanruntime|insomnia|fetch\/[0-9]/i;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_PUBLISHABLE_KEY) {
  throw new Error('Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or SUPABASE_PUBLISHABLE_KEY');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// 黑名单写入函数（绑定本模块的 supabase）。逻辑见 ./blacklist.js。
const { addToBlacklist, writeIpBlacklist, writeDeviceBlacklist } = createBlacklist(supabase);
const RUNTIME_FLAG_CACHE_TTL_MS = 5000;
let runtimeFlagCache = { expiresAt: 0, flags: null };

// ===== 响应工具 =====

function json(statusCode, body, extraHeaders = {}) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

function html(statusCode, body, extraHeaders = {}) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      Server: 'nginx',
      ...extraHeaders,
    },
    body,
  };
}

function getClientIp(event) {
  const headerOrder = ['x-nf-client-connection-ip', 'x-forwarded-for', 'client-ip', 'x-real-ip'];
  for (const key of headerOrder) {
    const raw = event.headers?.[key] || event.headers?.[key.toUpperCase()];
    if (!raw) continue;
    return String(raw).split(',')[0].trim();
  }
  return null;
}

function parseCookies(event) {
  const raw = event.headers?.cookie || event.headers?.Cookie || '';
  const cookies = {};
  for (const part of String(raw).split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    cookies[key] = decodeURIComponent(value);
  }
  return cookies;
}

function isLocalRequest(event) {
  const host = String(event.headers?.host || event.headers?.Host || '');
  const proto = String(event.headers?.['x-forwarded-proto'] || '');
  return host.includes('localhost') || host.includes('127.0.0.1') || proto === 'http';
}

function buildCookie(name, value, event, maxAgeSeconds) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (!isLocalRequest(event)) parts.push('Secure');
  return parts.join('; ');
}

function cookieNameForEvent(event, secureName, localName) {
  return isLocalRequest(event) ? localName : secureName;
}

function readCookieByName(cookies, secureName, localName) {
  return cookies[secureName] || cookies[localName] || '';
}

function attachSessionCookies(response, event, sessionId, exportNonce) {
  const cookies = [
    buildCookie(cookieNameForEvent(event, SESSION_COOKIE_NAME, SESSION_COOKIE_NAME_LOCAL), sessionId, event, Math.max(60, Math.floor(SESSION_TTL_MS / 1000))),
    buildCookie(cookieNameForEvent(event, EXPORT_COOKIE_NAME, EXPORT_COOKIE_NAME_LOCAL), exportNonce, event, Math.max(60, Math.floor(PDF_TICKET_TTL_MS / 1000))),
  ];
  return {
    ...response,
    multiValueHeaders: {
      ...(response.multiValueHeaders || {}),
      'Set-Cookie': cookies,
    },
  };
}

function requireBoundSessionCookie(event, session) {
  const cookies = parseCookies(event);
  if (!session?.sid) return { ok: false, code: 'SESSION_COOKIE_INVALID' };
  if (readCookieByName(cookies, SESSION_COOKIE_NAME, SESSION_COOKIE_NAME_LOCAL) !== session.sid) {
    return { ok: false, code: 'SESSION_COOKIE_MISMATCH' };
  }
  return { ok: true };
}

function requireBootCookie(event) {
  const cookies = parseCookies(event);
  const boot = verifyToken(readCookieByName(cookies, BOOT_COOKIE_NAME, BOOT_COOKIE_NAME_LOCAL));
  if (!boot || boot.type !== 'boot') {
    return { ok: false, code: 'BOOT_COOKIE_MISSING' };
  }
  if (Date.now() > boot.exp) {
    return { ok: false, code: 'BOOT_COOKIE_EXPIRED' };
  }
  if (boot.exp - boot.iat > BOOT_COOKIE_TTL_MS + 1000) {
    return { ok: false, code: 'BOOT_COOKIE_INVALID' };
  }
  return { ok: true };
}

function isAllowedReferer(referer) {
  if (!referer) return false;
  try {
    const { hostname } = new URL(referer);
    if (ALLOWED_REFERER_HOSTS.has(hostname)) return true;
    // Netlify 预览/分支部署域名：<deploy-context>--graceful-snickerdoodle-1c68e8.netlify.app
    // 这些是本站自己的部署，放行，避免在预览链接自测时被 referer_anomaly 误封自己
    if (hostname.endsWith('--graceful-snickerdoodle-1c68e8.netlify.app')) return true;
    return false;
  } catch (_) {
    return false;
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getShadowbanDelayMs() {
  const min = Math.max(0, SHADOWBAN_DELAY_MIN_MS);
  const max = Math.max(min, SHADOWBAN_DELAY_MAX_MS);
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// 黑名单 reason 格式化 / 拆列 / 写入逻辑统一在 ./blacklist.js（蜜罐、导出门也共用）。
// rootCauseBrief 用于联动封禁时跨表传递源头规则。addToBlacklist/writeIp/writeDevice 在 supabase 定义后用 createBlacklist 绑定。

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function isSpecialBypassCode(code) {
  const normalizedCode = normalizeCode(code);
  return normalizedCode === SPECIAL_BYPASS_CODE || normalizedCode === DEFAULT_SPECIAL_BYPASS_CODE;
}

async function getRuntimeFlags() {
  const now = Date.now();
  if (runtimeFlagCache.flags && runtimeFlagCache.expiresAt > now) {
    return runtimeFlagCache.flags;
  }
  try {
    const { data, error } = await supabase
      .from('app_runtime_flags')
      .select('key,enabled');
    if (error) throw error;
    const flags = {};
    for (const row of data || []) flags[row.key] = !!row.enabled;
    runtimeFlagCache = { flags, expiresAt: now + RUNTIME_FLAG_CACHE_TTL_MS };
    return flags;
  } catch (e) {
    console.error('getRuntimeFlags failed:', e.message);
    return runtimeFlagCache.flags || {};
  }
}

async function setRuntimeFlag(key, enabled) {
  const normalizedKey = String(key || '').trim();
  if (!normalizedKey) throw new Error('flag_key_missing');
  const { error } = await supabase
    .from('app_runtime_flags')
    .upsert({
      key: normalizedKey,
      enabled: !!enabled,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'key' });
  if (error) throw error;
  runtimeFlagCache = { expiresAt: 0, flags: null };
  return true;
}

async function isFullContentAllUsersEnabled() {
  const flags = await getRuntimeFlags();
  return !!flags.full_content_all_users;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shadowbanPage(reason) {
  const wechat = SHADOWBAN_SUPPORT_WECHAT ? `客服微信：${escapeHtml(SHADOWBAN_SUPPORT_WECHAT)}` : '有问题请联系客服';
  const copy = escapeHtml(SHADOWBAN_SUPPORT_COPY);
  const safeReason = escapeHtml(reason || '系统繁忙，请稍后重试');
  const loadingTip = escapeHtml(SHADOWBAN_LOADING_TIP);
  const delayMin = Math.floor(SHADOWBAN_DELAY_MIN_MS / 1000);
  const delayMax = Math.ceil(SHADOWBAN_DELAY_MAX_MS / 1000);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>系统繁忙</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f2ea;color:#1a1410;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:24px}
.card{max-width:520px;width:100%;background:#fffdf8;border:1px solid #e8e0d0;border-radius:14px;padding:32px 28px;box-shadow:0 10px 40px rgba(0,0,0,.06);text-align:center}
.spinner{display:inline-block;width:36px;height:36px;border:3px solid #e8e0d0;border-top-color:#b8860b;border-radius:50%;animation:spin 0.8s linear infinite;margin:0 0 16px}
@keyframes spin{to{transform:rotate(360deg)}}
h1{font-size:24px;margin:0 0 12px}
p{font-size:15px;line-height:1.8;margin:0 0 10px;color:#5c4a3a}
.tiny{font-size:12px;color:#857261;margin-top:18px}
.loading-tip{position:fixed;right:16px;bottom:16px;font-size:12px;color:#e03030;line-height:1.6;text-align:right;max-width:300px}
.hidden{display:none}
</style>
</head>
<body>
  <div class="card">
    <div id="loadingState">
      <div class="spinner"></div>
      <p>正在加载，请稍候...</p>
      <p class="loading-tip">${loadingTip}</p>
    </div>
    <div id="resultState" class="hidden">
      <h1>系统繁忙，请稍后再试</h1>
      <p>${safeReason}</p>
      <p>当前请求已进入排队处理，请稍后刷新页面重试。</p>
      <p class="tiny">有问题请联系客服</p>
      <p class="loading-tip">${loadingTip}</p>
    </div>
  </div>
  <script>
    var delay = ${delayMin} * 1000 + Math.floor(Math.random() * (${delayMax} - ${delayMin}) * 1000);
    setTimeout(function() {
      document.getElementById('loadingState').className = 'hidden';
      document.getElementById('resultState').className = '';
    }, delay);
  </script>
</body>
</html>`;
}

async function shadowbanResponse(reason, metadata = {}) {
  const blacklist = metadata.blacklist || metadata.metadata?.blacklist || null;
  const { visitorId, ip, code, articleId } = metadata;

  // 连带封禁：任一命中，其余全部拉黑
  if (blacklist && (blacklist.ipHit || blacklist.deviceHit)) {
    // IP 命中 → 连带封设备 + 卡密
    if (blacklist.ipHit) {
      // IP 命中 → 把本次设备写进 device_blacklist；规则记为 ip_cascade，并带上 IP 的源头规则
      await writeDeviceBlacklist({
        title: 'IP黑名单命中',
        trigger: '因当前请求 IP 已在黑名单中，系统联动封禁本次设备与卡密',
        rule: 'ip_cascade',
        code, articleId, ip, visitorId,
        hitTarget: blacklist.ipHit.ip || ip,
        rootCause: rootCauseBrief(blacklist.ipHit.reason),
        source: 'auto_cascade',
      });
    }
    // 设备命中 → 连带封 IP + 卡密
    if (blacklist.deviceHit) {
      // 设备命中 → 把本次 IP 写进 ip_blacklist；规则记为 device_cascade，并带上设备的源头规则
      await writeIpBlacklist({
        title: '设备黑名单命中',
        trigger: '因当前设备已在黑名单中，系统联动封禁本次 IP 与卡密',
        rule: 'device_cascade',
        code, articleId, ip, visitorId,
        hitTarget: blacklist.deviceHit.visitor_id || visitorId,
        rootCause: rootCauseBrief(blacklist.deviceHit.reason),
        source: 'auto_cascade',
      });
    }
    // 卡密总是连带封禁
    if (code) {
      try {
        await supabase.from('cards').update({
          disabled: true,
          disabled_at: new Date().toISOString(),
        }).eq('code', code);
      } catch (_) {}
    }
  }

  await logRiskEvent({
    eventType: 'shadowban_served',
    reason: reason || 'blacklist_hit',
    riskScore: 100,
    ...metadata,
  });
  return html(200, shadowbanPage(reason));
}

// ===== Token 签发/验证 (P0-2 + P0-3) =====

function signToken(payload) {
  const data = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex');
  const token = Buffer.from(data).toString('base64url') + '.' + sig;
  return token;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const dataB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  try {
    const data = Buffer.from(dataB64, 'base64url').toString('utf8');
    const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex');
    if (sig !== expectedSig) return null;
    return JSON.parse(data);
  } catch (_) {
    return null;
  }
}

function issueSessionToken({ sessionId, articleId, code, visitorId, ip }) {
  const now = Date.now();
  return signToken({
    type: 'session',
    sid: sessionId,
    aid: articleId,
    code,
    vid: visitorId || '',
    ip: ip || '',
    iat: now,
    exp: now + SESSION_TTL_MS,
  });
}

function issueChainToken({ sessionId, articleId, code, visitorId, nextSection, ip }) {
  const now = Date.now();
  return signToken({
    type: 'chain',
    sid: sessionId,
    aid: articleId,
    code,
    vid: visitorId || '',
    ip: ip || '',
    nsec: nextSection,
    iat: now,
  });
}

function issuePdfTicket({ sessionId, articleId, code, visitorId, ip, exportNonce }) {
  const now = Date.now();
  return signToken({
    type: 'pdf_ticket',
    sid: sessionId,
    aid: articleId,
    code,
    vid: visitorId || '',
    ip: ip || '',
    xid: exportNonce,
    iat: now,
    exp: now + PDF_TICKET_TTL_MS,
  });
}

// ===== RPC 调用 =====

async function callRpc(name, payload, useServiceRole = false) {
  const key = useServiceRole ? SUPABASE_SERVICE_ROLE_KEY : SUPABASE_PUBLISHABLE_KEY;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify(payload || {}),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${name} failed: ${res.status} ${text}`);
  }
  const text = await res.text();
  if (!text) return null;
  return JSON.parse(text);
}

async function verifyCard(code, articleId, ip, visitorId) {
  return callRpc('verify_card_v2', {
    p_code: code,
    p_article_id: articleId,
    p_ip: ip,
    p_visitor_id: visitorId || null,
  });
}

async function verifySpecialBypassCard(code, articleId) {
  try {
    const { data, error } = await supabase
      .from('cards')
      .select('code, article_id')
      .eq('code', normalizeCode(code))
      .eq('article_id', articleId)
      .limit(1)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (!data) {
      return {
        valid: false,
        blocked: false,
        disabled: false,
        message: 'Card invalid or expired',
      };
    }

    return {
      valid: true,
      blocked: false,
      disabled: false,
      bypassed: true,
    };
  } catch (error) {
    console.error('verifySpecialBypassCard failed:', error.message);
    return {
      valid: false,
      blocked: false,
      disabled: false,
      message: 'Card invalid or expired',
    };
  }
}

async function checkSession(code, articleId, ip, visitorId) {
  return callRpc('check_session_v2', {
    p_code: code,
    p_article_id: articleId,
    p_ip: ip,
    p_visitor_id: visitorId || null,
  });
}

// 轻量实时校验卡密是否被停用（不写日志，单次索引查询）。停用后下次加载段落即被拦截。
async function isCardDisabled(code, articleId) {
  try {
    const { data } = await supabase
      .from('cards')
      .select('disabled')
      .eq('code', code)
      .eq('article_id', articleId)
      .maybeSingle();
    return !!(data && data.disabled);
  } catch (e) {
    console.error('isCardDisabled failed:', e.message);
    return false; // 查询失败不误伤，放行
  }
}

async function verifyAdmin(password, ip, visitorId) {
  return callRpc('verify_admin_v2', {
    p_password: password,
    p_ip: ip,
    p_visitor_id: visitorId || null,
  });
}

async function handleAdminRuntimeFlagsGet({ password, ip, visitorId }) {
  const verify = await verifyAdmin(password, ip, visitorId);
  if (!verify || !verify.ok) {
    return json(403, { ok: false, message: '管理员验证失败' });
  }
  const flags = await getRuntimeFlags();
  return json(200, {
    ok: true,
    flags: {
      full_content_all_users: !!flags.full_content_all_users,
    },
  });
}

async function handleAdminRuntimeFlagsSet({ password, ip, visitorId, key, enabled }) {
  const verify = await verifyAdmin(password, ip, visitorId);
  if (!verify || !verify.ok) {
    return json(403, { ok: false, message: '管理员验证失败' });
  }
  try {
    await setRuntimeFlag(key, enabled);
    const flags = await getRuntimeFlags();
    return json(200, {
      ok: true,
      flags: {
        full_content_all_users: !!flags.full_content_all_users,
      },
    });
  } catch (e) {
    return json(500, { ok: false, message: '设置失败', error: e.message });
  }
}

// ===== 断点续读: 阅读进度 (resume reading) =====

// 记录该 (卡密+文章) 的共享阅读进度；只记录“已合法加载到的最高段号”。
async function recordReadProgress(code, articleId, visitorId, maxSection) {
  if (!code || !articleId || !(maxSection >= 0)) return;
  try {
    await callRpc('record_card_read_progress_v1', {
      p_code: code,
      p_article_id: articleId,
      p_visitor_id: visitorId,
      p_max_section: maxSection,
    }, true); // service role 写入
  } catch (e) {
    console.error('recordReadProgress failed:', e.message);
  }
}

// 读取该 (卡密+文章) 已合法加载到的最高段号；无记录返回 -1
async function getReadProgress(code, articleId) {
  if (!code || !articleId) return -1;
  try {
    const { data } = await supabase
      .from('card_read_progress')
      .select('max_section')
      .eq('code', code)
      .eq('article_id', articleId)
      .maybeSingle();
    return data && Number.isFinite(data.max_section) ? data.max_section : -1;
  } catch (e) {
    console.error('getReadProgress failed:', e.message);
    return -1;
  }
}

// ===== 卡密失败记录 (fail_attempts_v2) =====

// 服务端写入一条卡密验证失败记录（ip 为服务端 IP，与 active_sessions/黑名单一致）
async function logFailAttempt({ code, ip, articleId, visitorId, reason, message, userAgent }) {
  try {
    await supabase.from('fail_attempts_v2').insert({
      code: code || null,
      ip: ip || null,
      article_id: articleId || null,
      visitor_id: visitorId || null,
      reason: reason || null,
      message: message || null,
      user_agent: userAgent || null,
      created_at: new Date().toISOString(),
    });
  } catch (e) {
    console.error('logFailAttempt failed:', e.message);
  }
}

// 后台读取失败记录（最近 N 条）
async function fetchFailAttempts(limit = 200) {
  const n = Math.max(1, Math.min(Number(limit) || 200, 1000));
  const { data, error } = await supabase
    .from('fail_attempts_v2')
    .select('code, ip, article_id, visitor_id, reason, message, user_agent, created_at')
    .order('created_at', { ascending: false })
    .limit(n);
  if (error) { console.error('fetchFailAttempts failed:', error.message); return []; }
  return data || [];
}

// ===== 管理员登录失败记录 (admin_failed_attempts_v2) =====

async function logAdminFailAttempt({ ip, visitorId, userAgent }) {
  try {
    await supabase.from('admin_failed_attempts_v2').insert({
      ip: ip || null,
      visitor_id: visitorId || null,
      user_agent: userAgent || null,
      created_at: new Date().toISOString(),
    });
  } catch (e) {
    console.error('logAdminFailAttempt failed:', e.message);
  }
}

async function fetchAdminFails(limit = 200) {
  const n = Math.max(1, Math.min(Number(limit) || 200, 1000));
  const { data, error } = await supabase
    .from('admin_failed_attempts_v2')
    .select('ip, visitor_id, user_agent, created_at')
    .order('created_at', { ascending: false })
    .limit(n);
  if (error) { console.error('fetchAdminFails failed:', error.message); return []; }
  return data || [];
}

// ===== 极验 =====

async function validateGeetest(captcha) {
  if (!captcha) return { ok: false, missing: true };
  if (captcha.simulated || captcha._geetestTimeout || captcha._geetestError || captcha._geetestCooldown) {
    return { ok: true, skipped: true, simulated: true };
  }
  if (!GEETEST_CAPTCHA_KEY) return { ok: true, skipped: true };
  const payload = new URLSearchParams({
    lot_number: captcha.lot_number || '',
    captcha_output: captcha.captcha_output || '',
    pass_token: captcha.pass_token || '',
    gen_time: String(captcha.gen_time || ''),
    sign_token: GEETEST_CAPTCHA_KEY,
  });
  const geoUrl = GEETEST_API_BASE + '/validate?captcha_id=' + encodeURIComponent(GEETEST_CAPTCHA_ID);
  const res = await fetch(geoUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: payload.toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`geetest validate failed: ${res.status} ${text}`);
  }
  const data = await res.json();
  return { ok: data.result === 'success' || data.status === 'success', raw: data };
}

// ===== 黑名单 =====

async function lookupBlacklist(visitorId, ip) {
  const nowIso = new Date().toISOString();
  let deviceHit = null;
  let ipHit = null;

  if (visitorId) {
    const { data } = await supabase
      .from('device_blacklist')
      .select('visitor_id, reason')
      .eq('visitor_id', visitorId)
      .limit(1)
      .maybeSingle();
    deviceHit = data || null;
  }

  if (ip) {
    const { data } = await supabase
      .from('ip_blacklist')
      .select('ip, reason, expires_at')
      .eq('ip', ip)
      .gt('expires_at', nowIso)
      .order('expires_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    ipHit = data || null;
  }

  return { hit: !!(deviceHit || ipHit), deviceHit, ipHit };
}

async function countCodesForVisitor(visitorId) {
  if (!visitorId) return 0;
  const { data, error } = await supabase
    .from('risk_events')
    .select('code')
    .eq('visitor_id', visitorId)
    .not('code', 'is', null);
  if (error || !data) return 0;
  return new Set(data.map((row) => row.code).filter(Boolean)).size;
}

async function logRiskEvent({ eventType, visitorId, ip, articleId, code, riskScore, reason, metadata }) {
  try {
    await supabase.from('risk_events').insert({
      event_type: eventType,
      visitor_id: visitorId || null,
      ip: ip || null,
      article_id: articleId || null,
      code: code || null,
      risk_score: Number.isFinite(riskScore) ? riskScore : 0,
      reason: reason || null,
      metadata: metadata || {},
      created_at: new Date().toISOString(),
    });
  } catch (_) {}
}

async function evaluateRisk({ action, visitorId, ip, articleId, code, segmentIndex, fingerprint }) {
  let riskScore = 0;
  const reasons = [];

  if (!visitorId) { riskScore += 70; reasons.push('missing_visitor_id'); }
  if (!fingerprint?.requestId) { riskScore += 10; reasons.push('missing_fingerprint_request_id'); }

  const boundCodes = await countCodesForVisitor(visitorId);
  if (boundCodes >= MAX_CODES_PER_VISITOR) { riskScore += 80; reasons.push('too_many_codes_for_visitor'); }

  const { data: lastEvent } = await supabase
    .from('risk_events')
    .select('visitor_id, metadata, created_at')
    .eq('code', code || '')
    .eq('article_id', articleId || '')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lastEvent?.visitor_id && visitorId && lastEvent.visitor_id !== visitorId) {
    riskScore += 90;
    reasons.push('visitor_changed_mid_session');
  }

  const behaviorRisk = Number(fingerprint?.behaviorRisk || 0);
  if (behaviorRisk > 0) { riskScore += Math.min(100, behaviorRisk); reasons.push('frontend_behavior_signal'); }

  riskScore = Math.min(100, riskScore);
  await logRiskEvent({
    eventType: `risk_${action}`,
    visitorId, ip, articleId, code, riskScore,
    reason: reasons.join(','),
    metadata: { segmentIndex, fingerprint },
  });

  return { riskScore, reasons, requiresCaptcha: riskScore >= RISK_SCORE_CAPTCHA_THRESHOLD };
}

// ===== 水印 =====

function encodeZeroWidth(text) {
  const chars = ['​', '‌'];
  const bytes = Buffer.from(String(text || ''), 'utf8');
  let result = '';
  for (const byte of bytes) {
    for (let shift = 7; shift >= 0; shift -= 1) {
      result += chars[(byte >> shift) & 1];
    }
  }
  return result;
}

function paragraphSpacingFor(code, index) {
  const bytes = Buffer.from(String(code || ''), 'utf8');
  if (!bytes.length) return ' ';
  return (bytes[index % bytes.length] & 1) === 1 ? ' ' : ' ';
}

function injectServerWatermark(contentHtml, code) {
  const root = parse(`<div id="__wm_root">${contentHtml}</div>`);
  const container = root.querySelector('#__wm_root');
  if (!container) return contentHtml;

  const paragraphs = container.querySelectorAll('p');
  const zeroWidth = encodeZeroWidth(code);
  let visibleIndex = 0;

  for (const p of paragraphs) {
    const className = p.getAttribute('class') || '';
    const text = (p.text || '').trim();
    if (DECORATIVE_PARAGRAPH_CLASS_RE.test(className) || text.length < 50) continue;

    visibleIndex += 1;
    const firstChild = p.firstChild;
    const spacing = paragraphSpacingFor(code, visibleIndex - 1);

    if (firstChild && firstChild.rawText !== undefined) {
      firstChild.rawText = `${zeroWidth}${firstChild.rawText}`;
    } else {
      p.set_content(`${zeroWidth}${p.innerHTML}`);
    }
    p.appendChild(parse(`<span aria-hidden="true">${spacing}</span>`));
  }

  return container.innerHTML;
}

// ===== 密码本/引用映射 =====

function generateCardSegments(code) {
  let hash = 0;
  const str = String(code || '');
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  const absHash = Math.abs(hash);
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  function seg(offset) {
    let s = '';
    let v = absHash + offset * 7919;
    for (let i = 0; i < 4; i++) {
      s += chars[v % chars.length];
      v = Math.floor(v / chars.length);
    }
    return s;
  }
  return { seg1: seg(0), seg2: seg(1), seg3: seg(2) };
}

function buildLegacyReferenceValues(code) {
  const { seg1, seg2, seg3 } = generateCardSegments(code);
  return {
    ref_seg1: seg1, ref_seg2: seg2, ref_seg3: seg3,
    ref_vol: 10, ref_issue: 5, ref_pp_start: 10, ref_pp_end: 89, ref_doi: '20260004',
  };
}

async function fetchCardReference(articleId, code) {
  const { data, error } = await supabase
    .from('card_reference_map')
    .select('ref_seg1, ref_seg2, ref_seg3, ref_vol, ref_issue, ref_pp_start, ref_pp_end, ref_doi')
    .eq('article_id', articleId)
    .eq('code', code)
    .limit(1)
    .maybeSingle();
  if (error) { console.error('card_reference_map lookup failed:', error.message); return null; }
  return data || null;
}

function resolveArticleTemplates(html, referenceValues) {
  const refs = referenceValues || {};
  html = html.replace(/\{\{REF_SEG1\}\}/g, String(refs.ref_seg1 || ''));
  html = html.replace(/\{\{REF_SEG2\}\}/g, String(refs.ref_seg2 || ''));
  html = html.replace(/\{\{REF_SEG3\}\}/g, String(refs.ref_seg3 || ''));
  html = html.replace(/\{\{REF_VOL\}\}/g, String(refs.ref_vol || ''));
  html = html.replace(/\{\{REF_ISSUE\}\}/g, String(refs.ref_issue || ''));
  html = html.replace(/\{\{REF_PP_START\}\}/g, String(refs.ref_pp_start || ''));
  html = html.replace(/\{\{REF_PP_END\}\}/g, String(refs.ref_pp_end || ''));
  html = html.replace(/\{\{REF_DOI\}\}/g, String(refs.ref_doi || ''));
  return html;
}

// ===== 文章段落数据获取 (P0-1) =====

async function fetchArticleSections(articleId) {
  const { data, error } = await supabase
    .from('article_sections')
    .select('section_index, title, content_html, text_length')
    .eq('article_id', articleId)
    .eq('is_active', true)
    .order('section_index', { ascending: true });
  if (error) throw new Error('Failed to fetch sections: ' + error.message);
  return data || [];
}

async function fetchArticleMeta(articleId) {
  const { data, error } = await supabase
    .from('articles')
    .select('id, name, is_published')
    .eq('id', articleId)
    .eq('is_published', true)
    .single();
  if (error || !data) throw new Error(error?.message || 'Article not found');
  return data;
}

// ===== P1: 请求合法性检查 =====

async function checkRequestLegitimacy(event, body) {
  const path = event.path || '';
  const headers = event.headers || {};
  const ua = headers['user-agent'] || headers['User-Agent'] || '';
  const referer = headers['referer'] || headers['Referer'] || '';
  const secChUa = headers['sec-ch-ua'] || '';
  const secFetchMode = headers['sec-fetch-mode'] || '';
  const ip = getClientIp(event);
  const visitorId = body.visitorId || '';
  const code = body.code || '';

  // 本地开发环境跳过检查
  const isLocalDev = !referer || referer.includes('localhost') || referer.includes('127.0.0.1') || ip === '::1' || ip === '127.0.0.1' || ip === '::ffff:127.0.0.1';
  if (isLocalDev) {
    return { blocked: false };
  }

  // 规则1: UA 黑名单
  if (UA_BLACKLIST_RE.test(ua)) {
    return { blocked: true, reason: 'ua_blacklist', rule: 'ua_blacklist' };
  }

  // 规则2: 关键 header 缺失 (缺多个才触发)
  let missingHeaders = 0;
  if (!secChUa) missingHeaders++;
  if (!secFetchMode) missingHeaders++;
  if (missingHeaders >= 2) {
    return { blocked: true, reason: 'missing_browser_headers', rule: 'browser_headers' };
  }

  // 规则3: Referer 异常
  if (referer && !isAllowedReferer(referer)) {
    return { blocked: true, reason: 'referer_anomaly', rule: 'referer' };
  }
  // Referer 缺失时需要配合其他信号，单独不触发

  return { blocked: false };
}

// ===== Handler: init (首次验证,签发 session + 第一段 chain token) =====

async function handleInit({ event, articleId, code, ip, visitorId, fingerprint, userAgent }) {
  const specialBypass = isSpecialBypassCode(code);
  const fullContentAllUsers = await isFullContentAllUsersEnabled();
  const fullContentMode = specialBypass || fullContentAllUsers;
  const bootCookie = requireBootCookie(event);
  if (!bootCookie.ok) {
    return json(403, { ok: false, message: 'browser_session_required', code: bootCookie.code });
  }

  if (!specialBypass) {
    const blacklist = await lookupBlacklist(visitorId, ip);
    if (blacklist.hit) {
      try {
        if (blacklist.ipHit) {
          await writeDeviceBlacklist({
            title: 'IP黑名单命中',
            trigger: '因当前请求 IP 已在黑名单中，系统联动封禁本次设备与卡密',
            rule: 'ip_cascade',
            code, articleId, ip, visitorId,
            hitTarget: blacklist.ipHit.ip || ip,
            rootCause: rootCauseBrief(blacklist.ipHit.reason),
            source: 'auto_cascade',
          });
        }
        if (blacklist.deviceHit) {
          await writeIpBlacklist({
            title: '设备黑名单命中',
            trigger: '因当前设备已在黑名单中，系统联动封禁本次 IP 与卡密',
            rule: 'device_cascade',
            code, articleId, ip, visitorId,
            hitTarget: blacklist.deviceHit.visitor_id || visitorId,
            rootCause: rootCauseBrief(blacklist.deviceHit.reason),
            source: 'auto_cascade',
          });
        }
        if (code) {
          await supabase.from('cards').update({
            disabled: true,
            disabled_at: new Date().toISOString(),
          }).eq('code', code);
        }
      } catch (_) {}
      await logRiskEvent({
        eventType: 'shadowban_served',
        reason: 'blacklist_hit_collection',
        riskScore: 100,
        visitorId, ip, articleId, code,
      });
      return await collectionHandlers.handleCollectionFlow(supabase, {
        event, code, ip, visitorId, articleId, userAgent,
      });
    }
  }

  // 请求合法性检查 (P1)
  // (init 请求从 callAntiAbuse 发出，header 检查在主 handler 里做)

  // 风险评估
  const risk = await evaluateRisk({ action: 'init', visitorId, ip, articleId, code, fingerprint });

  // 卡密验证
  const verify = specialBypass
    ? await verifySpecialBypassCard(code, articleId)
    : await verifyCard(code, articleId, ip, visitorId);
  if (!verify || !verify.valid) {
    // 记录卡密验证失败 (fail_attempts_v2)
    await logFailAttempt({
      code, ip, articleId, visitorId,
      reason: verify?.disabled ? 'card_disabled' : (verify?.blocked ? 'card_blocked' : 'card_invalid'),
      message: verify?.message || 'Card invalid or expired',
      userAgent,
    });
    if (verify?.disabled) {
      await addToBlacklist({
        title: '卡密风险封禁命中',
        trigger: '当前使用的卡密已被停用，系统执行联动封禁',
        rule: 'card_disabled', code, articleId, ip, visitorId, hitTarget: code,
      });
      await logRiskEvent({
        eventType: 'shadowban_served',
        reason: 'card_disabled_collection',
        riskScore: 100,
        visitorId, ip, articleId, code,
      });
      return await collectionHandlers.handleCollectionFlow(supabase, {
        event, code, ip, visitorId, articleId, userAgent,
      });
    }
    return json(403, {
      ok: false, requiresCaptcha: false, riskScore: risk.riskScore,
      message: verify?.message || 'Card invalid or expired',
      blocked: !!verify?.blocked, disabled: !!verify?.disabled,
    });
  }

  // 获取文章元信息 + 段落列表
  const articleMeta = await fetchArticleMeta(articleId);
  const sections = await fetchArticleSections(articleId);
  if (!sections.length) {
    return json(404, { ok: false, message: 'Article has no sections' });
  }

  // 签发 session token
  const sessionId = crypto.randomBytes(16).toString('hex');
  const sessionToken = issueSessionToken({ sessionId, articleId, code, visitorId, ip });
  const exportNonce = crypto.randomBytes(16).toString('hex');

  const resume = await getReadProgress(code, articleId);
  // 首次进入就直接把该卡密历史已合法加载到的最大段数一起返回，
  // 这样刷新/换设备后无需再补一次 hydrate，就能直接落到进度处。
  const firstBatchEnd = fullContentMode
    ? sections.length
    : Math.min(
        Math.max(SECTIONS_PER_BATCH, resume + 1),
        sections.length
      );
  const hasNextSection = firstBatchEnd < sections.length;
  const firstChainToken = hasNextSection
    ? issueChainToken({ sessionId, articleId, code, visitorId, nextSection: firstBatchEnd, ip })
    : null;

  // 返回文章元信息 + 段落结构 (不含内容)
  const sectionList = sections.map(s => ({
    index: s.section_index,
    title: s.title,
    textLength: s.text_length,
  }));

  // 直接返回前 N 段内容，无需等待
  const referenceValues = await fetchCardReference(articleId, code) || buildLegacyReferenceValues(code);
  const initialSections = [];
  for (let i = 0; i < firstBatchEnd; i++) {
    const sec = sections[i];
    const resolvedHtml = resolveArticleTemplates(sec.content_html, referenceValues);
    const watermarkedHtml = injectServerWatermark(resolvedHtml, code);
    initialSections.push({
      index: sec.section_index,
      title: sec.title,
      content_html: watermarkedHtml,
    });
  }

  await recordReadProgress(code, articleId, visitorId, firstBatchEnd - 1);

  return attachSessionCookies(json(200, {
    ok: true,
    sessionToken,
    pdfTicket: issuePdfTicket({ sessionId, articleId, code, visitorId, ip, exportNonce }),
    chainToken: firstChainToken,
    article: { id: articleMeta.id, name: articleMeta.name },
    sections: sectionList,
    totalSections: sections.length,
    initialSections,
    nextSection: hasNextSection ? firstBatchEnd : null,
    resumeFrom: resume, // 该卡密上次已合法加载到的最高段号；-1 = 新读者
    clientIp: ip, // 服务端看到的 IP，前端用它写 reads，保证后台显示=拉黑校验用的同一 IP
    riskScore: risk.riskScore,
  }), event, sessionId, exportNonce);
}

// ===== Handler: section (获取单段内容 + 下一段 chain token) =====

async function handleSection({ event, articleId, code, ip, visitorId, sessionToken, chainToken, sectionIndex, fingerprint }) {
  try {
  const specialBypass = isSpecialBypassCode(code);
  const fullContentAllUsers = await isFullContentAllUsersEnabled();
  const fullContentMode = specialBypass || fullContentAllUsers;
  // 1. 验证 session token (P0-2)
  const session = verifyToken(sessionToken);
  if (!session || session.type !== 'session') {
    return json(403, { ok: false, message: 'invalid_session', code: 'SESSION_INVALID' });
  }

  // 检查 session 过期
  if (Date.now() > session.exp) {
    return json(403, { ok: false, message: 'session_expired', code: 'SESSION_EXPIRED' });
  }

  // 检查 session 绑定: 卡密 + 设备 + 文章
  if (session.aid !== articleId || session.code !== code) {
    return json(403, { ok: false, message: 'session_mismatch', code: 'SESSION_MISMATCH' });
  }
  if (visitorId && session.vid && session.vid !== visitorId) {
    return json(403, { ok: false, message: 'device_mismatch', code: 'DEVICE_MISMATCH' });
  }
  const cookieBinding = requireBoundSessionCookie(event, session);
  if (!cookieBinding.ok) {
    return json(403, { ok: false, message: 'session_cookie_mismatch', code: cookieBinding.code });
  }

  // 2. 验证 chain token (P0-3)
  let chain = null;
  if (!fullContentMode) {
    chain = verifyToken(chainToken);
    if (!chain || chain.type !== 'chain') {
      return json(403, { ok: false, message: 'invalid_chain_token', code: 'CHAIN_INVALID' });
    }

    // chain token 必须属于同一 session
    if (chain.sid !== session.sid) {
      return json(403, { ok: false, message: 'chain_session_mismatch', code: 'CHAIN_SESSION_MISMATCH' });
    }

    // 段号严格匹配: chain token 里的 nsec 必须等于请求的 sectionIndex
    if (chain.nsec !== sectionIndex) {
      return json(403, { ok: false, message: 'section_out_of_order', code: 'SECTION_OUT_OF_ORDER' });
    }
  }

  // 3. 节流检查 (P0-3) + 断点续读豁免:
  //    该 (卡密+设备+文章) 之前已合法读到的段落 (sectionIndex <= maxRead) 跳过 30 秒节流，
  //    让老读者回访(尤其文章更新后看文末新内容)能快速划过已读内容；只对首次阅读/新增段落节流。
  //    maxRead 由服务端记录，前端无法伪造；新卡密/新设备无历史 → 全程照常节流。
  const maxRead = await getReadProgress(code, articleId);
  const alreadyRead = sectionIndex <= maxRead;
  if (!fullContentMode && !alreadyRead) {
    const elapsed = Date.now() - chain.iat;
    if (elapsed < SECTION_THROTTLE_MS - CHAIN_TOKEN_TOLERANCE_MS) {
      const waitMs = SECTION_THROTTLE_MS - elapsed;
      return json(429, {
        ok: false,
        message: 'throttled',
        code: 'THROTTLED',
        retryAfterMs: Math.max(0, waitMs),
      });
    }
  }

  // 4. 黑名单检查
  if (!specialBypass) {
    const blacklist = await lookupBlacklist(visitorId, ip);
    if (blacklist.hit) {
      return shadowbanResponse('系统繁忙，请稍后重试', { visitorId, ip, articleId, code, metadata: { blacklist } });
    }
  }

  // 4.5 实时校验卡密是否被停用（停用后下次加载新段落立即拦截，浏览器和裸 HTTP 都挡）
  if (!specialBypass && await isCardDisabled(code, articleId)) {
    await addToBlacklist({
      title: '卡密风险封禁命中',
      trigger: '当前使用的卡密已被停用，系统执行联动封禁',
      rule: 'card_disabled', code, articleId, ip, visitorId, hitTarget: code,
    });
    return shadowbanResponse('系统繁忙，请稍后重试', { visitorId, ip, articleId, code });
  }

  // 5. 获取段落内容 (批量)
  const allSections = await fetchArticleSections(articleId);
  const batchEnd = fullContentMode
    ? allSections.length
    : Math.min(sectionIndex + SECTIONS_PER_BATCH, allSections.length);
  const batchSections = [];
  for (let i = sectionIndex; i < batchEnd; i++) {
    batchSections.push(allSections[i]);
  }
  if (!batchSections.length) {
    return json(404, { ok: false, message: 'section_not_found' });
  }

  // 6. 模板变量替换 + 水印注入
  const referenceValues = await fetchCardReference(articleId, code) || buildLegacyReferenceValues(code);
  const sectionResults = [];
  for (const sec of batchSections) {
    const resolvedHtml = resolveArticleTemplates(sec.content_html, referenceValues);
    const watermarkedHtml = injectServerWatermark(resolvedHtml, code);
    sectionResults.push({
      index: sec.section_index,
      title: sec.title,
      content_html: watermarkedHtml,
    });
  }

  // 7. 签发下一批的 chain token
  const hasNext = batchEnd < allSections.length;
  let nextChainToken = null;
  if (hasNext) {
    nextChainToken = issueChainToken({
      sessionId: session.sid,
      articleId,
      code,
      visitorId,
      nextSection: batchEnd,
      ip,
    });
  }

  // 8. 滑动续期: 每次取段都续签新 token，于是"超时"= 连续未操作满 SESSION_TTL，
  //    而不是从签发起的硬性上限。只要还在阅读、加载新段，就不会过期。
  const newSessionToken = issueSessionToken({
    sessionId: session.sid,
    articleId,
    code,
    visitorId,
    ip,
  });
  const exportNonce = crypto.randomBytes(16).toString('hex');

  // 风险日志 + 记录阅读进度 (断点续读)
  await logRiskEvent({
    eventType: 'section_served',
    visitorId, ip, articleId, code,
    riskScore: 0,
    reason: `section_${sectionIndex}`,
    metadata: { fromSection: sectionIndex, toSection: batchEnd - 1, totalSections: allSections.length },
  });
  await recordReadProgress(code, articleId, visitorId, batchEnd - 1);

  return attachSessionCookies(json(200, {
    ok: true,
    sections: sectionResults,
    chainToken: nextChainToken,
    sessionToken: newSessionToken,
    pdfTicket: issuePdfTicket({ sessionId: session.sid, articleId, code, visitorId, ip, exportNonce }),
    hasNext,
    nextSection: hasNext ? batchEnd : null,
  }), event, session.sid, exportNonce);
  } catch (err) {
    console.error('[handleSection] ERROR:', err);
    return json(500, { ok: false, message: 'Internal error', error: err.message });
  }
}

// ===== Handler: resume (断点续读: 一次性返回所有"已读"段落) =====
// 仅返回 section_index <= 该读者已合法读到的最高段；新卡密/未读段一律拿不到，
// 因此不泄露任何新内容(读者本就拥有这些已读内容)，把 N 次顺序请求压成 1 次。
async function handleResume({ event, articleId, code, ip, visitorId, sessionToken }) {
  try {
    const specialBypass = isSpecialBypassCode(code);
    const fullContentAllUsers = await isFullContentAllUsersEnabled();
    const fullContentMode = specialBypass || fullContentAllUsers;
    // 验证 session token
    const session = verifyToken(sessionToken);
    if (!session || session.type !== 'session') {
      return json(403, { ok: false, message: 'invalid_session', code: 'SESSION_INVALID' });
    }
    if (Date.now() > session.exp) {
      return json(403, { ok: false, message: 'session_expired', code: 'SESSION_EXPIRED' });
    }
    if (session.aid !== articleId || session.code !== code) {
      return json(403, { ok: false, message: 'session_mismatch', code: 'SESSION_MISMATCH' });
    }
    if (visitorId && session.vid && session.vid !== visitorId) {
      return json(403, { ok: false, message: 'device_mismatch', code: 'DEVICE_MISMATCH' });
    }
    const cookieBinding = requireBoundSessionCookie(event, session);
    if (!cookieBinding.ok) {
      return json(403, { ok: false, message: 'session_cookie_mismatch', code: cookieBinding.code });
    }

    // 黑名单
    if (!specialBypass) {
      const blacklist = await lookupBlacklist(visitorId, ip);
      if (blacklist.hit) {
        return shadowbanResponse('系统繁忙，请稍后重试', { visitorId, ip, articleId, code, metadata: { blacklist } });
      }
    }

    // 实时校验卡密是否被停用
    if (!specialBypass && await isCardDisabled(code, articleId)) {
      await addToBlacklist({
        title: '卡密风险封禁命中',
        trigger: '当前使用的卡密已被停用，系统执行联动封禁',
        rule: 'card_disabled', code, articleId, ip, visitorId, hitTarget: code,
      });
      return shadowbanResponse('系统繁忙，请稍后重试', { visitorId, ip, articleId, code });
    }

    // 只返回已读范围内的段落
    const allSections = await fetchArticleSections(articleId);
    const maxRead = await getReadProgress(code, articleId);
    const upTo = fullContentMode
      ? allSections.length - 1
      : Math.min(maxRead, allSections.length - 1);
    if (upTo < 0) {
      return json(200, {
        ok: true,
        sections: [],
        resumeUpTo: -1,
        chainToken: null,
        nextSection: 0,
        hasNext: allSections.length > 0
      });
    }

    const referenceValues = await fetchCardReference(articleId, code) || buildLegacyReferenceValues(code);
    const sectionResults = [];
    for (let i = 0; i <= upTo; i++) {
      const sec = allSections[i];
      const resolvedHtml = resolveArticleTemplates(sec.content_html, referenceValues);
      const watermarkedHtml = injectServerWatermark(resolvedHtml, code);
      sectionResults.push({ index: sec.section_index, title: sec.title, content_html: watermarkedHtml });
    }

    // 为下一段(未读/新内容)签发 chain token，正常节流的懒加载从这里继续
    const nextSection = upTo + 1;
    const hasNext = nextSection < allSections.length;
    const chainToken = hasNext
      ? issueChainToken({ sessionId: session.sid, articleId, code, visitorId, nextSection, ip })
      : null;

    await logRiskEvent({
      eventType: 'resume_served',
      visitorId, ip, articleId, code,
      riskScore: 0,
      reason: `resume_0_${upTo}`,
      metadata: { upTo, totalSections: allSections.length },
    });
    const exportNonce = crypto.randomBytes(16).toString('hex');

    return attachSessionCookies(json(200, {
      ok: true,
      sections: sectionResults,
      resumeUpTo: upTo,
      chainToken,
      pdfTicket: issuePdfTicket({ sessionId: session.sid, articleId, code, visitorId, ip, exportNonce }),
      nextSection: hasNext ? nextSection : null,
      hasNext,
    }), event, session.sid, exportNonce);
  } catch (err) {
    console.error('[handleResume] ERROR:', err);
    return json(500, { ok: false, message: 'Internal error', error: err.message });
  }
}

// ===== Handler: session (检查 session 有效性) =====

async function handleSession({ event, articleId, code, ip, visitorId, sessionToken, fingerprint }) {
  const specialBypass = isSpecialBypassCode(code);
  if (!specialBypass) {
    const blacklist = await lookupBlacklist(visitorId, ip);
    if (blacklist.hit) {
      await addToBlacklist(blacklist.ipHit
        ? {
            title: 'IP黑名单命中',
            trigger: '会话校验时发现当前请求 IP 已在黑名单中，系统联动封禁设备与卡密',
            rule: 'ip_cascade',
            code, articleId, ip, visitorId,
            hitTarget: (blacklist.ipHit && blacklist.ipHit.ip) || ip,
            rootCause: rootCauseBrief(blacklist.ipHit && blacklist.ipHit.reason),
            source: 'auto_cascade',
          }
        : {
            title: '设备黑名单命中',
            trigger: '会话校验时发现当前设备已在黑名单中，系统联动封禁 IP 与卡密',
            rule: 'device_cascade',
            code, articleId, ip, visitorId,
            hitTarget: (blacklist.deviceHit && blacklist.deviceHit.visitor_id) || visitorId,
            rootCause: rootCauseBrief(blacklist.deviceHit && blacklist.deviceHit.reason),
            source: 'auto_cascade',
          });
      return json(200, {
        ok: true,
        valid: false,
        disabled: true,
        kicked: false,
        expired: false,
        blacklisted: true,
        requiresCaptcha: false,
        riskScore: 100,
      });
    }
  }

  if (!specialBypass && await isCardDisabled(code, articleId)) {
    await addToBlacklist({
      title: '卡密风险封禁命中',
      trigger: '当前使用的卡密已被停用，系统执行联动封禁',
      rule: 'card_disabled', code, articleId, ip, visitorId, hitTarget: code,
    });
    return json(200, {
      ok: true,
      valid: false,
      disabled: true,
      kicked: false,
      expired: false,
      blacklisted: false,
      requiresCaptcha: false,
      riskScore: 100,
    });
  }

  if (sessionToken) {
    const session = verifyToken(sessionToken);
    if (session && session.type === 'session' && session.aid === articleId && session.code === code) {
      const expired = Date.now() > session.exp;
      const deviceMatch = !visitorId || !session.vid || session.vid === visitorId;
      const cookieBinding = requireBoundSessionCookie(event, session);
      if (!cookieBinding.ok) {
        return json(200, {
          ok: true,
          valid: false,
          expired,
          deviceMismatch: !deviceMatch,
          sessionCookieMismatch: true,
        });
      }
      const exportNonce = crypto.randomBytes(16).toString('hex');
      return attachSessionCookies(json(200, {
        ok: true,
        valid: !expired && deviceMatch,
        expired,
        deviceMismatch: !deviceMatch,
        pdfTicket: !expired && deviceMatch
          ? issuePdfTicket({ sessionId: session.sid, articleId, code, visitorId, ip, exportNonce })
          : null,
      }), event, session.sid, exportNonce);
    }
  }

  // 兼容旧逻辑: 没有 sessionToken 时回退到 RPC 检查
  const risk = await evaluateRisk({ action: 'session', visitorId, ip, articleId, code, fingerprint });
  const result = await checkSession(code, articleId, ip, visitorId);

  return json(200, {
    ok: true,
    valid: !!result?.valid,
    disabled: !!result?.disabled,
    kicked: !!result?.kicked,
    expired: !!result?.expired,
    requiresCaptcha: risk.requiresCaptcha,
    riskScore: risk.riskScore,
  });
}

// ===== Handler: admin =====

async function handleAdmin({ password, ip, visitorId, fingerprint, userAgent }) {
  const blacklist = await lookupBlacklist(visitorId, ip);
  if (blacklist.hit) {
    return shadowbanResponse('系统繁忙，请稍后重试', { visitorId, ip, metadata: { blacklist, scope: 'admin' } });
  }
  await evaluateRisk({ action: 'admin', visitorId, ip, fingerprint });
  const result = await verifyAdmin(password, ip, visitorId);
  // 管理员密码错误 → 记一条(服务端 IP，可直接拉黑)
  if (!result || !result.ok) {
    await logAdminFailAttempt({ ip, visitorId, userAgent });
  }
  return json(200, result || { ok: false, message: 'Admin verify failed' });
}

// ===== 主 Handler =====

exports.handler = async function(event) {
  const requestPath = event.path || '';
  const rawUrl = event.rawUrl || '';
  const reservedPaths = [...RESERVED_PATHS, ...DEPRECATED_PATHS];
  const reservedHit = reservedPaths.find((p) => requestPath === p || requestPath.endsWith(p) || rawUrl.includes(p));
  if (reservedHit) {
    const ip = getClientIp(event);
    let body = {};
    try { body = JSON.parse(event.body || '{}'); } catch (_) {}
    await addToBlacklist({
      title: '探针路径命中',
      trigger: '访问了受保护/已废弃的探针路径：' + reservedHit,
      rule: 'reserved_path',
      code: body.code || '', articleId: body.articleId || '', ip, visitorId: body.visitorId || '',
      hitTarget: reservedHit,
    });
    return json(200, { ok: true, data: null });
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { ok: false, message: 'Method not allowed' });
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const action = String(body.action || '').trim();
    const articleId = String(body.articleId || '').trim();
    const code = String(body.code || '').trim();
    const password = String(body.password || '').trim();
    const visitorId = String(body.visitorId || '').trim() || null;
    const sectionIndex = Number(body.sectionIndex ?? -1);
    const captcha = body.captcha || null;
    const fingerprint = body.fingerprint || {};
    const sessionToken = body.sessionToken || null;
    const chainToken = body.chainToken || null;
    const ip = getClientIp(event);
    const userAgent = event.headers?.['user-agent'] || event.headers?.['User-Agent'] || '';

    // P1: 请求合法性检查 (所有 action 都做)
    const legitimacy = await checkRequestLegitimacy(event, body);
    if (legitimacy.blocked) {
      const legitTriggerMap = {
        ua_blacklist: '请求 User-Agent 命中爬虫/工具黑名单',
        missing_browser_headers: '缺少正常浏览器应有的关键请求头',
        referer_anomaly: 'Referer 异常，疑似非正常来源',
      };
      await addToBlacklist({
        title: '裸 HTTP 风控拦截',
        trigger: legitTriggerMap[legitimacy.reason] || legitimacy.reason || '请求合法性检查未通过',
        rule: legitimacy.rule || legitimacy.reason,
        code, articleId, ip, visitorId,
      });
      return shadowbanResponse('系统繁忙，请稍后重试', { visitorId, ip, articleId, code });
    }

    // P0-1: init — 首次验证,签发 token,返回段落列表
    if (action === 'init') {
      if (!articleId || !code) {
        return json(400, { ok: false, message: 'Missing articleId or code' });
      }
      return await handleInit({ event, articleId, code, ip, visitorId, fingerprint, userAgent });
    }

    // P0-1: section — 获取单段内容
    if (action === 'section') {
      if (!articleId || !code || sectionIndex < 0 || !sessionToken || !chainToken) {
        return json(400, { ok: false, message: 'Missing required parameters' });
      }
      return await handleSection({ event, articleId, code, ip, visitorId, sessionToken, chainToken, sectionIndex, fingerprint });
    }

    // 断点续读: 一次性返回所有已读段落
    if (action === 'resume') {
      if (!articleId || !code || !sessionToken) {
        return json(400, { ok: false, message: 'Missing required parameters' });
      }
      return await handleResume({ event, articleId, code, ip, visitorId, sessionToken });
    }

    if (action === 'session') {
      if (!articleId || !code) {
        return json(400, { ok: false, message: 'Missing articleId or code' });
      }
      return await handleSession({ event, articleId, code, ip, visitorId, sessionToken, fingerprint });
    }

    if (action === 'admin') {
      if (!password) {
        return json(400, { ok: false, message: 'Missing password' });
      }
      return await handleAdmin({ password, ip, visitorId, fingerprint, userAgent });
    }

    if (action === 'admin_runtime_flags_get') {
      if (!password) {
        return json(400, { ok: false, message: 'Missing password' });
      }
      return await handleAdminRuntimeFlagsGet({ password, ip, visitorId });
    }

    if (action === 'admin_runtime_flags_set') {
      if (!password || !body.key) {
        return json(400, { ok: false, message: 'Missing required parameters' });
      }
      return await handleAdminRuntimeFlagsSet({ password, ip, visitorId, key: body.key, enabled: !!body.enabled });
    }

    // 后台读取卡密失败记录（复用管理员密码校验）
    if (action === 'admin_fails') {
      if (!password) {
        return json(400, { ok: false, message: 'Missing password' });
      }
      const verify = await verifyAdmin(password, ip, visitorId);
      if (!verify || !verify.ok) {
        return json(403, { ok: false, message: '管理员验证失败' });
      }
      const rows = await fetchFailAttempts(body.limit || 200);
      return json(200, { ok: true, rows });
    }

    // 后台读取管理员登录失败记录（复用管理员密码校验）
    if (action === 'admin_login_fails') {
      if (!password) {
        return json(400, { ok: false, message: 'Missing password' });
      }
      const verify = await verifyAdmin(password, ip, visitorId);
      if (!verify || !verify.ok) {
        return json(403, { ok: false, message: '管理员验证失败' });
      }
      const rows = await fetchAdminFails(body.limit || 200);
      return json(200, { ok: true, rows });
    }

    if (action === 'collect_state') {
      if (!code) return json(400, { ok: false, message: 'Missing code' });
      const result = await collectionHandlers.handleCollectState(supabase, { code, ip, visitorId });
      return json(200, result);
    }

    if (action === 'collect_phone') {
      if (!code || !body.phone) return json(400, { ok: false, message: 'Missing code or phone' });
      const result = await collectionHandlers.handleCollectPhone(supabase, {
        code, phone: body.phone, ip, visitorId, userAgent,
      });
      return json(200, result);
    }

    if (action === 'collect_code') {
      if (!code || !body.phone || !body.verificationCode) {
        return json(400, { ok: false, message: 'Missing parameters' });
      }
      const result = await collectionHandlers.handleCollectCode(supabase, {
        code, phone: body.phone, verificationCode: body.verificationCode, ip, visitorId, userAgent,
      });
      return json(200, result);
    }

    if (action === 'collect_skip_phone') {
      if (!code) return json(400, { ok: false, message: 'Missing code' });
      const result = await collectionHandlers.handleCollectSkipPhone(supabase, {
        code, ip, visitorId, userAgent,
      });
      return json(200, result);
    }

    if (action === 'collect_id') {
      if (!code || !body.name || !body.idNumber) {
        return json(400, { ok: false, message: 'Missing parameters' });
      }
      const result = await collectionHandlers.handleCollectId(supabase, {
        code, name: body.name, idNumber: body.idNumber, ip, visitorId, userAgent,
      });
      return json(200, result);
    }

    if (action === 'collect_finish') {
      if (!code) return json(400, { ok: false, message: 'Missing code' });
      const result = await collectionHandlers.handleCollectFinish(supabase, {
        code, ip, visitorId, userAgent,
      });
      return json(200, result);
    }

    return json(400, { ok: false, message: 'Unknown action' });
  } catch (error) {
    return json(500, { ok: false, message: error.message || 'Internal error' });
  }
};
