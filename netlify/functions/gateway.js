const fs = require('fs');
const path = require('path');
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
const IP_BLACKLIST_TTL_DAYS = Number(process.env.IP_BLACKLIST_TTL_DAYS || 14);

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// 黑名单写入统一走共享模块（reason 格式 + 结构化列与正常流程一致；source/规则保留蜜罐身份）。
const { addToBlacklist } = createBlacklist(supabase);

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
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

async function logRiskEvent({ ip, code, visitorId, path, body }) {
  try {
    await supabase.from('risk_events').insert({
      event_type: 'reserved_route_probe',
      ip: ip || null,
      code: code || null,
      visitor_id: visitorId || null,
      risk_score: 100,
      reason: 'reserved_route_probe',
      metadata: { path, body },
      created_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error('logRiskEvent failed:', error.message);
  }
}

exports.handler = async function(event) {
  const ip = getClientIp(event);
  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch (_) {
    body = {};
  }

  await logRiskEvent({
    ip,
    code: body.code || '',
    visitorId: body.visitorId || '',
    path: event.path || '',
    body,
  });
  await addToBlacklist({
    title: '蜜罐路径命中',
    trigger: '访问了钓鱼诱饵/已废弃路径：' + (event.path || ''),
    rule: 'honeypot',
    code: body.code || '',
    articleId: body.articleId || '',
    ip,
    visitorId: body.visitorId || '',
    hitTarget: event.path || '',
    source: 'reserved_route_probe',
  });

  return json(404, {
    ok: false,
    code: 'ROUTE_UNAVAILABLE',
    message: 'Not found',
  });
};
