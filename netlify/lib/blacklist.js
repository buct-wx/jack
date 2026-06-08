// 黑名单写入的唯一真源：格式化 reason + 拆结构化列 + 首次快照/重复累加。
// 三个写入方（private-content.js 正常阅读流程、gateway.js 蜜罐、api-export.js 导出门）都用它，
// 但各自传入自己的 { title, rule, trigger, ... }，所以记录格式统一、来源身份各自保留。
//
// 用法：const { createBlacklist } = require('.../blacklist');
//       const { addToBlacklist, writeIpBlacklist, writeDeviceBlacklist } = createBlacklist(supabase);
//       await addToBlacklist({ title, trigger, rule, code, articleId, ip, visitorId, hitTarget, rootCause, source });

const IP_BLACKLIST_TTL_DAYS = Number(process.env.IP_BLACKLIST_TTL_DAYS || 14);

// 拼一条人能直接看懂、含完整上下文的封禁说明（reason 列；其余字段也会拆成独立列）。
function formatBlacklistReason(ctx) {
  const { title, trigger, rule, code, articleId, ip, visitorId, hitTarget, rootCause } = ctx || {};
  const v = (x) => { const s = String(x == null ? '' : x).trim(); return s || '未提供'; };
  const parts = [title || '黑名单命中'];
  if (trigger) parts.push('触发原因：' + trigger);
  const rl = String(rule == null ? '' : rule).trim();
  if (rl) parts.push('命中规则：' + rl);
  parts.push('使用卡密：' + v(code));
  parts.push('文章标识：' + v(articleId));
  parts.push('请求IP：' + v(ip));
  parts.push('设备标识：' + v(visitorId));
  const ht = String(hitTarget == null ? '' : hitTarget).trim();
  if (ht) parts.push('命中对象：' + ht);
  const rc = String(rootCause == null ? '' : rootCause).trim();
  if (rc) parts.push('源头封禁规则：' + rc);
  return parts.join('；');
}

// 从一条完整 reason 里提炼"源头规则"摘要：取 标题+触发原因+命中规则（去掉卡密及之后的明细），联动封禁时跨表传递根因。
function rootCauseBrief(reason) {
  const s = String(reason || '').trim();
  if (!s) return '';
  return s.split('；使用卡密')[0].trim();
}

// 首次封禁要写入的结构化字段快照（同时生成人读的 reason）。
function buildBlacklistFields(ctx) {
  const t = (x) => { const s = String(x == null ? '' : x).trim(); return s || null; };
  return {
    hit_type: t(ctx.title),
    block_rule: t(ctx.rule),
    trigger_desc: t(ctx.trigger),
    block_code: t(ctx.code),
    article_id: t(ctx.articleId),
    hit_target: t(ctx.hitTarget),
    root_rule: t(ctx.rootCause),
    reason: formatBlacklistReason(ctx),
  };
}

// 把本次卡密去重并入已有清单（逗号分隔，限长）。多张=多卡盗卖信号。
function mergeCodesUsed(existing, code) {
  const c = String(code || '').trim();
  const list = String(existing || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (c && !list.includes(c)) list.push(c);
  return list.join(', ').slice(0, 2000) || null;
}

// 绑定一个 supabase 客户端，返回三个写黑名单的函数。
function createBlacklist(supabase) {
  // 写 ip_blacklist：14 天过期（IP 会轮换）。首次 INSERT 写全字段快照；
  // 重复命中只累加 trigger_count / codes_used / last_trigger_at 并顺延过期，不覆盖首次快照。
  async function writeIpBlacklist(ctx) {
    const ip = ctx.ip;
    if (!ip) return;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + IP_BLACKLIST_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { data: existing } = await supabase.from('ip_blacklist')
      .select('id, codes_used, trigger_count').eq('ip', ip).limit(1).maybeSingle();
    let err;
    if (existing) {
      ({ error: err } = await supabase.from('ip_blacklist').update({
        trigger_count: (existing.trigger_count || 1) + 1,
        last_trigger_at: nowIso,
        codes_used: mergeCodesUsed(existing.codes_used, ctx.code),
        expires_at: expiresAt,
      }).eq('id', existing.id));
    } else {
      ({ error: err } = await supabase.from('ip_blacklist').insert({
        ip, source: ctx.source || 'auto_blacklist', expires_at: expiresAt,
        ...buildBlacklistFields(ctx),
        codes_used: mergeCodesUsed('', ctx.code),
        trigger_count: 1, last_trigger_at: nowIso,
      }));
    }
    if (err) console.error('[blacklist] ip_blacklist write failed:', err.message, 'ip=', ip);
  }

  // 写 device_blacklist：永久（visitorId 指向具体设备）。首次写快照，重复只累加。
  async function writeDeviceBlacklist(ctx) {
    const visitorId = ctx.visitorId;
    if (!visitorId) return;
    const nowIso = new Date().toISOString();
    const { data: existing } = await supabase.from('device_blacklist')
      .select('id, codes_used, trigger_count').eq('visitor_id', visitorId).limit(1).maybeSingle();
    let err;
    if (existing) {
      ({ error: err } = await supabase.from('device_blacklist').update({
        trigger_count: (existing.trigger_count || 1) + 1,
        last_trigger_at: nowIso,
        codes_used: mergeCodesUsed(existing.codes_used, ctx.code),
      }).eq('id', existing.id));
    } else {
      ({ error: err } = await supabase.from('device_blacklist').insert({
        visitor_id: visitorId, source: ctx.source || 'auto_blacklist',
        ...buildBlacklistFields(ctx),
        codes_used: mergeCodesUsed('', ctx.code),
        trigger_count: 1, last_trigger_at: nowIso,
      }));
    }
    if (err) console.error('[blacklist] device_blacklist write failed:', err.message, 'visitorId=', visitorId);
  }

  // 联动封禁：把同一次封禁上下文写进 IP + 设备两表，并停用卡密。
  async function addToBlacklist(ctx) {
    await writeIpBlacklist(ctx);
    await writeDeviceBlacklist(ctx);
    if (ctx.code) {
      const { error: cardErr } = await supabase.from('cards').update({
        disabled: true,
        disabled_at: new Date().toISOString(),
      }).eq('code', ctx.code);
      if (cardErr) console.error('[addToBlacklist] cards update failed:', cardErr.message, 'code=', ctx.code);
    }
    console.log('[addToBlacklist] done ip=', ctx.ip, 'visitorId=', ctx.visitorId, 'code=', ctx.code, 'rule=', ctx.rule);
  }

  return { writeIpBlacklist, writeDeviceBlacklist, addToBlacklist };
}

module.exports = { createBlacklist, formatBlacklistReason, rootCauseBrief };
