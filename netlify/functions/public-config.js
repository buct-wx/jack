const crypto = require('crypto');

const TOKEN_SECRET = process.env.TOKEN_SECRET || '';
const BOOT_COOKIE_NAME = '__Host-jq_boot';
const BOOT_COOKIE_NAME_LOCAL = 'jq_boot';
const BOOT_COOKIE_TTL_MS = Number(process.env.BOOT_COOKIE_TTL_MS || 10 * 60 * 1000);

function signToken(payload) {
  const data = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex');
  return Buffer.from(data).toString('base64url') + '.' + sig;
}

function isLocalRequest(event) {
  const host = String(event.headers?.host || event.headers?.Host || '');
  const proto = String(event.headers?.['x-forwarded-proto'] || '');
  return host.includes('localhost') || host.includes('127.0.0.1') || proto === 'http';
}

function buildBootCookie(event) {
  if (!TOKEN_SECRET) return null;
  const now = Date.now();
  const token = signToken({ type: 'boot', iat: now, exp: now + BOOT_COOKIE_TTL_MS });
  const cookieName = isLocalRequest(event) ? BOOT_COOKIE_NAME_LOCAL : BOOT_COOKIE_NAME;
  const parts = [
    `${cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(60, Math.floor(BOOT_COOKIE_TTL_MS / 1000))}`,
  ];
  if (!isLocalRequest(event)) parts.push('Secure');
  return parts.join('; ');
}

exports.handler = async function(event) {
  const bootCookie = buildBootCookie(event);
  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
    },
    multiValueHeaders: bootCookie ? { 'Set-Cookie': [bootCookie] } : undefined,
    body: JSON.stringify({
      fingerprintJsPublicKey: process.env.FINGERPRINTJS_PUBLIC_KEY || '',
      geetestCaptchaId: process.env.GEETEST_CAPTCHA_ID || '',
      shadowbanSupportWechat: process.env.SHADOWBAN_SUPPORT_WECHAT || '',
      shadowbanSupportCopy: process.env.SHADOWBAN_SUPPORT_COPY || '如误伤请联系客服微信核验',
      riskScoreCaptchaThreshold: Number(process.env.RISK_SCORE_CAPTCHA_THRESHOLD || 50),
      checkpointParagraphs: [1, 15, 35, 55],
    }),
  };
};
