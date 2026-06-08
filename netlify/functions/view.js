const privateContent = require('../lib/private-content');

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

function tryParseBody(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    return {};
  }
}

function mapRequest(body) {
  const mode = String(body.mode || '').trim();

  if (mode === 'open') {
    return {
      action: 'init',
      articleId: body.article,
      code: body.code,
      visitorId: body.visitorId,
      fingerprint: body.proof,
    };
  }

  if (mode === 'flow') {
    return {
      action: 'section',
      articleId: body.article,
      code: body.code,
      visitorId: body.visitorId,
      fingerprint: body.proof,
      sessionToken: body.state,
      chainToken: body.flow,
      sectionIndex: body.cursor,
    };
  }

  if (mode === 'hydrate') {
    return {
      action: 'resume',
      articleId: body.article,
      code: body.code,
      visitorId: body.visitorId,
      fingerprint: body.proof,
      sessionToken: body.state,
    };
  }

  if (mode === 'sync') {
    return {
      action: 'session',
      articleId: body.article,
      code: body.code,
      visitorId: body.visitorId,
      fingerprint: body.proof,
      sessionToken: body.state,
    };
  }

  if (mode === 'admin') {
    return {
      action: 'admin',
      password: body.password,
      visitorId: body.visitorId,
      fingerprint: body.proof,
    };
  }

  if (mode === 'admin_fails' || mode === 'admin_login_fails') {
    return {
      action: mode,
      password: body.password,
      visitorId: body.visitorId,
      limit: body.limit,
    };
  }

  if (mode === 'admin_runtime_flags_get') {
    return {
      action: 'admin_runtime_flags_get',
      password: body.password,
      visitorId: body.visitorId,
    };
  }

  if (mode === 'admin_runtime_flags_set') {
    return {
      action: 'admin_runtime_flags_set',
      password: body.password,
      visitorId: body.visitorId,
      key: body.key,
      enabled: body.enabled,
    };
  }

  if (mode === 'collect_state') {
    return { action: 'collect_state', code: body.code, visitorId: body.visitorId };
  }
  if (mode === 'collect_phone') {
    return { action: 'collect_phone', code: body.code, phone: body.phone, visitorId: body.visitorId };
  }
  if (mode === 'collect_code') {
    return { action: 'collect_code', code: body.code, phone: body.phone, verificationCode: body.verificationCode, visitorId: body.visitorId };
  }
  if (mode === 'collect_skip_phone') {
    return { action: 'collect_skip_phone', code: body.code, visitorId: body.visitorId };
  }
  if (mode === 'collect_id') {
    return { action: 'collect_id', code: body.code, name: body.name, idNumber: body.idNumber, visitorId: body.visitorId };
  }
  if (mode === 'collect_finish') {
    return { action: 'collect_finish', code: body.code, visitorId: body.visitorId };
  }

  return null;
}

function mapResponse(data) {
  if (!data || typeof data !== 'object') return data;

  if (data.article && Array.isArray(data.sections) && Object.prototype.hasOwnProperty.call(data, 'initialSections')) {
    return {
      ok: !!data.ok,
      state: data.sessionToken || null,
      flow: data.chainToken || null,
      article: data.article,
      outline: [],
      count: data.totalSections || 0,
      segments: data.initialSections || [],
      next: data.nextSection,
      resumeTo: data.resumeFrom,
      clientIp: data.clientIp || null,
      risk: data.riskScore || 0,
    };
  }

  if (Array.isArray(data.sections) && (Object.prototype.hasOwnProperty.call(data, 'hasNext') || Object.prototype.hasOwnProperty.call(data, 'nextSection'))) {
    return {
      ok: !!data.ok,
      segments: data.sections || [],
      flow: data.chainToken || null,
      state: data.sessionToken || null,
      more: !!data.hasNext,
      next: data.nextSection,
      resumeTo: data.resumeUpTo,
    };
  }

  if (Object.prototype.hasOwnProperty.call(data, 'valid')) {
    return {
      ok: !!data.ok,
      valid: !!data.valid,
      disabled: !!data.disabled,
      kicked: !!data.kicked,
      expired: !!data.expired,
      deviceMismatch: !!data.deviceMismatch,
      risk: data.riskScore || 0,
      requiresCaptcha: !!data.requiresCaptcha,
    };
  }

  if (Object.prototype.hasOwnProperty.call(data, 'flags')) {
    return {
      ok: !!data.ok,
      flags: data.flags || {},
    };
  }

  return data;
}

exports.handler = async function(event) {
  if (event.httpMethod !== 'POST') {
    return json(405, { ok: false, message: 'Method not allowed' });
  }

  const incoming = tryParseBody(event.body);
  const mapped = mapRequest(incoming);
  if (!mapped) {
    return json(400, { ok: false, message: 'Unsupported mode' });
  }

  const forwardedEvent = {
    ...event,
    path: '/.netlify/functions/view',
    rawUrl: event.rawUrl || '',
    body: JSON.stringify(mapped),
  };

  const response = await privateContent.handler(forwardedEvent);
  const contentType = response?.headers?.['Content-Type'] || response?.headers?.['content-type'] || '';

  if (!contentType.includes('application/json')) {
    return response;
  }

  const originalData = tryParseBody(response.body);
  const remapped = mapResponse(originalData);
  const headers = {
    ...(response.headers || {}),
  };

  return {
    ...response,
    headers,
    body: JSON.stringify(remapped),
  };
};
