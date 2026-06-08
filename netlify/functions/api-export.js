const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { createBlacklist } = require('../lib/blacklist');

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
const TOKEN_SECRET = process.env.TOKEN_SECRET || '';
const IP_BLACKLIST_TTL_DAYS = Number(process.env.IP_BLACKLIST_TTL_DAYS || 14);
const SESSION_COOKIE_NAME = '__Host-jq_sid';
const SESSION_COOKIE_NAME_LOCAL = 'jq_sid';
const EXPORT_COOKIE_NAME = '__Host-jq_xid';
const EXPORT_COOKIE_NAME_LOCAL = 'jq_xid';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !TOKEN_SECRET) {
  throw new Error('Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or TOKEN_SECRET');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// 黑名单写入统一走共享模块（reason 格式 + 结构化列与正常流程一致；source/规则保留导出门身份）。
const { addToBlacklist } = createBlacklist(supabase);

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
    cookies[trimmed.slice(0, eqIndex).trim()] = decodeURIComponent(trimmed.slice(eqIndex + 1).trim());
  }
  return cookies;
}

function readCookieByName(cookies, secureName, localName) {
  return cookies[secureName] || cookies[localName] || '';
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

async function logRiskEvent({ eventType, visitorId, ip, articleId, code, reason, metadata }) {
  try {
    await supabase.from('risk_events').insert({
      event_type: eventType,
      visitor_id: visitorId || null,
      ip: ip || null,
      article_id: articleId || null,
      code: code || null,
      risk_score: 100,
      reason: reason || null,
      metadata: metadata || {},
      created_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error('logRiskEvent failed:', error.message);
  }
}

// 导出门各失败原因码 → 人话
const EXPORT_TRIGGER_MAP = {
  pdf_export_missing_ticket: '导出请求缺少票据',
  pdf_export_invalid_ticket: '导出票据无效/非法',
  pdf_export_expired_ticket: '导出票据已过期',
  pdf_export_article_mismatch: '导出票据与文章不匹配',
  pdf_export_session_cookie_mismatch: '导出会话 cookie 不匹配',
  pdf_export_nonce_cookie_mismatch: '导出 nonce cookie 不匹配',
};

exports.handler = async function(event) {
  if (event.httpMethod !== 'GET') {
    return json(405, { ok: false, message: 'Method not allowed' });
  }

  const articleId = String(event.queryStringParameters?.articleId || '').trim();
  const ticket = String(event.queryStringParameters?.ticket || '').trim();
  const ip = getClientIp(event);
  const userAgent = event.headers?.['user-agent'] || event.headers?.['User-Agent'] || '';
  const referer = event.headers?.referer || event.headers?.Referer || '';
  const decoded = verifyToken(ticket);
  const cookies = parseCookies(event);

  const code = decoded?.code || '';
  const visitorId = decoded?.vid || '';
  const boundArticleId = decoded?.aid || articleId;
  let reason = 'pdf_export_attempt';
  let shouldBlacklist = false;
  let valid = true;
  if (!ticket) {
    reason = 'pdf_export_missing_ticket';
    valid = false;
    shouldBlacklist = true;
  } else if (!decoded || decoded.type !== 'pdf_ticket') {
    reason = 'pdf_export_invalid_ticket';
    valid = false;
    shouldBlacklist = true;
  } else if (Date.now() > decoded.exp) {
    reason = 'pdf_export_expired_ticket';
    valid = false;
    shouldBlacklist = true;
  } else if (articleId && decoded.aid !== articleId) {
    reason = 'pdf_export_article_mismatch';
    valid = false;
    shouldBlacklist = true;
  } else if (readCookieByName(cookies, SESSION_COOKIE_NAME, SESSION_COOKIE_NAME_LOCAL) !== decoded.sid) {
    reason = 'pdf_export_session_cookie_mismatch';
    valid = false;
    shouldBlacklist = true;
  } else if (readCookieByName(cookies, EXPORT_COOKIE_NAME, EXPORT_COOKIE_NAME_LOCAL) !== decoded.xid) {
    reason = 'pdf_export_nonce_cookie_mismatch';
    valid = false;
    shouldBlacklist = true;
  } else {
    reason = 'pdf_export_bound_session_disabled';
  }

  await logRiskEvent({
    eventType: 'pdf_export_attempt',
    visitorId,
    ip,
    articleId: boundArticleId,
    code,
    reason,
    metadata: {
      path: event.path || '',
      referer,
      userAgent,
      ticketType: decoded?.type || null,
      ticketArticleId: decoded?.aid || null,
      requestedArticleId: articleId || null,
      sessionCookiePresent: !!readCookieByName(cookies, SESSION_COOKIE_NAME, SESSION_COOKIE_NAME_LOCAL),
      exportCookiePresent: !!readCookieByName(cookies, EXPORT_COOKIE_NAME, EXPORT_COOKIE_NAME_LOCAL),
    },
  });

  if (shouldBlacklist) {
    await addToBlacklist({
      title: '导出门触发',
      trigger: EXPORT_TRIGGER_MAP[reason] || reason || '走了 AI/PDF 导出口',
      rule: reason,
      code,
      articleId: boundArticleId,
      ip,
      visitorId,
      hitTarget: event.path || '',
      source: 'pdf_export_tripwire',
    });
  }

  return json(403, {
    ok: false,
    code: valid ? 'PDF_EXPORT_DISABLED' : 'PDF_EXPORT_FORBIDDEN',
    message: valid
      ? 'PDF export is currently unavailable for this bound browser session.'
      : 'PDF export requires the original browser session.',
  });
};
