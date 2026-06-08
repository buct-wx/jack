# 黑名单两表 · 列解读 & 使用指南

> 适用表：`ip_blacklist`（封 IP，14 天过期）、`device_blacklist`（封设备指纹，永久）。
> 这些结构化列由 `supabase-blacklist-reason-columns.sql` 添加（2026-05-27）。
> 写入逻辑统一在 `netlify/lib/blacklist.js`。每次使用的完整流水在 `risk_events` 表。

---

## 1. 每个列是什么意思

| 列 | 意思 | 首次封禁后会不会变 |
|---|---|---|
| `hit_type` | **命中类型**：这条是什么封禁。如 `卡密风险封禁命中`/`IP黑名单命中`/`设备黑名单命中`/`蜜罐路径命中`/`导出门触发`/`裸 HTTP 风控拦截` | 冻结（永远记首次）|
| `block_rule` | **规则码**：当初触犯了哪条规则（机器码，见第 2 节字典）| 冻结 |
| `trigger_desc` | **触发原因**：人话描述为什么被封 | 冻结 |
| `block_code` | **首次封禁时用的卡密** | 冻结 |
| `codes_used` | **这个 IP/设备累计用过的所有不同卡密**（去重、逗号分隔）。⭐ **多张 = 多卡盗卖的强信号** | 每次新卡来都追加 |
| `article_id` | 涉及的文章（如 `ai_infra_2`）| 冻结 |
| `hit_target` | **命中对象**：联动封禁时具体命中的那个 IP 或设备码；蜜罐/导出门则是被访问的路径 | 冻结 |
| `root_rule` | **源头规则**：联动封禁时，从"触发它的那一边"带过来的最初规则。⭐ **查"这台设备/这个 IP 最初到底因为啥进来的"就看它** | 冻结 |
| `trigger_count` | **累计触发次数**：被封后又来撞了几次 | 每次 +1 |
| `last_trigger_at` | 最近一次触发时间 | 每次更新 |
| `reason` | 首次完整说明（把上面字段拼成的一行汇总，留着看全貌用）| 冻结 |
| `source` | 写入来源标签：`auto_blacklist`/`auto_cascade`/`reserved_route_probe`(蜜罐)/`pdf_export_tripwire`(导出门) | — |
| `expires_at` | （仅 `ip_blacklist`）到期时间，14 天，每次再撞顺延 | 每次顺延 |

---

## 2. `block_rule` / `root_rule` 规则码字典（含"误伤风险"）

| 规则码 | 含义 | 误伤风险 |
|---|---|---|
| `card_disabled` | 卡密已被停用还来用 | 低（基本是已处理过的卡）|
| `honeypot` | 访问了蜜罐/诱饵假路径（正常人不会碰）| **极低**（基本是爬虫）|
| `reserved_path` | 访问了受保护/已废弃探针路径 | **极低** |
| `pdf_export_*` | 走 AI/PDF 导出门（`missing/invalid/expired_ticket` 等）| 低（正常读者不走导出口）|
| `ua_blacklist` | User-Agent 命中爬虫/工具特征 | 低 |
| `browser_headers` | 裸 HTTP，缺正常浏览器请求头 | **中**（个别异常客户端可能误伤）|
| `referer` | Referer 异常 | **较高**（隐私插件/特殊浏览器可能去掉 Referer，最易误伤）|
| `ip_cascade` | 因 IP 已在黑名单 → 联动封了这台设备 | 看 `root_rule`（真因在源头）|
| `device_cascade` | 因设备已在黑名单 → 联动封了这个 IP | 看 `root_rule` |

> 看到 `ip_cascade`/`device_cascade` 别停在这——**真正的原因看同一行的 `root_rule`**。

---

## 3. 怎么读一行（3 步）

1. **看 `block_rule` + `root_rule`** → 当初为什么被封（硬规则还是软规则）。
2. **看 `codes_used` + `trigger_count`** → 用过几张卡、撞了几次。
3. 需要完整时间线再看 `reason`，或去 `risk_events` 查流水。

**判断盗卖 vs 误伤：**

```
硬规则(honeypot/reserved_path/pdf_export_*/browser_headers) + 多卡 或 多IP   → 真盗卖，保持封禁
软规则(referer)  + 单卡 + 单IP + trigger_count 不高                          → 可能误伤，考虑解封
```

⚠️ **别只看 `trigger_count` 高就定罪**——被误伤的正常用户不停刷新重试，次数也会涨。一定要结合 `root_rule` 和 `codes_used` 一起看。

---

## 4. 常用排查 SQL（粘进 Supabase SQL Editor 跑）

**A. 客户拿卡密来投诉，查他为什么被封**（按卡密找两个表）：
```sql
select 'device' as 表, hit_type, block_rule, root_rule, codes_used, trigger_count, last_trigger_at
from device_blacklist where codes_used ilike '%KY-XXXX-XXXX-XXXX%'
union all
select 'ip' as 表, hit_type, block_rule, root_rule, codes_used, trigger_count, last_trigger_at
from ip_blacklist where codes_used ilike '%KY-XXXX-XXXX-XXXX%';
```

**B. 揪多卡盗卖**（一个设备/IP 用了多张卡）：
```sql
select visitor_id, codes_used, trigger_count, hit_type, root_rule
from device_blacklist
where codes_used like '%,%'           -- 含逗号 = 不止一张卡
order by trigger_count desc;
```

**C. 看某设备的完整使用流水**（每次什么时间、什么卡、什么 IP；不覆盖）：
```sql
select created_at, code, ip, reason
from risk_events
where visitor_id = '设备指纹值'
order by created_at desc;
```

**D. 排查可能误伤**（软规则 + 只一张卡 + 撞得少）：
```sql
select * from ip_blacklist
where block_rule = 'referer'
  and codes_used not like '%,%'
  and trigger_count <= 2;
```

---

## 5. 误封了想解封怎么办

- **解封 IP**：从 `ip_blacklist` 删掉那行（或等 `expires_at` 自动到期，14 天）。
- **解封设备**：从 `device_blacklist` 删掉那行（永久表，不会自动过期，必须手删）。
- **恢复卡密**：到 `cards` 表把该卡 `disabled` 改回 `false`。
- 三者通常要一起做（因为是联动封的）。删之前先按第 4 节确认确实是误伤。

> 注意：删除是"解封当下"。如果对方是真盗卖，解封后他再来还会被重新封（规则没变）。
