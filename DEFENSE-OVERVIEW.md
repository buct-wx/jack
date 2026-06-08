# JackalQuant 防御系统总览（deploy12）

> 给程序员对接用。描述当前**实际实现**（不是设计稿），含数据表速查、拉黑流程、IP 坑、部署清单。
> 最后更新：2026-05-29

---

## 1. 整体架构

```
浏览器(前端 index.html，只是“外壳”)
   │  ① 静态页面 + CSS + JS（不含正文 API 细节）
   │  ② 只调用公开阅读入口 `/v`
   │  ③ 只看到公开导出入口 `/api/export?ticket=...`
   ▼
Netlify Functions (netlify/functions/*.js)
   │  ① `view.js` = 公开阅读入口
   │  ② `api-export.js` = 公开机器导出入口
   │  ③ `gateway.js` = 蜜罐/探针入口（取代旧 get-section.js）
   ▼
私有正文层 (`netlify/lib/private-content.js`)
   │  真正的正文获取、节流、token、黑名单、水印都只活在这里
   │
   ▼
Supabase (Postgres + RPC)   ← 正文、卡密、日志、黑名单
```

- **正文 HTML 存在 Supabase，不在前端**。前端只拿到"已分段、已替换占位符、已加水印"的片段。
- **真实正文接口名已从浏览器世界移除**。前端 bundle 中不再出现 `get-section`，浏览器只知道 `/v`。
- **AI / 机器只看到一个官方导出前门**：`/api/export?ticket=...`。
- 部署到 Netlify **只发布代码**，不动 Supabase 数据库。

### 当前部署的 Functions（公开 6 个）
| 函数 | 作用 |
|---|---|
| `view.js` | **新的公开阅读入口**。前端只调用它；负责把公开字段映射到私有正文逻辑 |
| `api-export.js` | **新的公开机器导出入口**。唯一对外暴露给 AI 的 PDF 前门；命中即记风险/封禁 |
| `gateway.js` | **蜜罐/探针入口**。蜜罐路径（`/api/raw-content`、`/api/v2/article/dump`）经 netlify.toml redirect 转发到它，命中即记风险 + 拉黑 + 返回 404。**取代了旧的 `get-section.js`** |
| `public-articles.js` | 首页文章列表（只返回 name/excerpt/cover/updated_at，**不含正文**）|
| `public-config.js` | 下发前端用的公开配置（FingerprintJS key、极验 id 等）|
| `export-pdf.js` | 旧 PDF 探针副本；当前真实公开入口改为 `api-export.js` |

### 私有模块（不暴露为路由）
| 模块 | 作用 |
|---|---|
| `netlify/lib/private-content.js` | **真正的正文逻辑**：卡密校验、正文分段、水印、session/chain token、续读、风控、黑名单 |
| `netlify/lib/blacklist.js` | **黑名单写入唯一真源**：reason 格式化 + 结构化列 + 首次快照/重复累加。private-content / gateway / api-export 共用。见 §4c |

> 已删除：`get-article.js`（旧全文后门）、`get-section.js` / `get-section 2.js`（旧正文路由探针，已被 `gateway.js` 取代）。**不要再加回来。**
> 正文主链路在 `private-content.js`，仅由 `view.js` 在服务端内部调用。

---

## 2. Supabase 数据表速查（你该看哪个）

| 表 | 行数(约) | 是什么 | 什么时候看 |
|---|---|---|---|
| **`articles`** | 1 | 整篇文章全文 `content_html` + 标题/excerpt(卡片三行文字)/封面 | 改卡片文字、改文章元信息 |
| **`article_sections`** | 262 | 文章**分段**版（private-content 实际下发的就是这个）| 改正文内容、查分段 |
| **`cards`** | 2306 | 卡密表（code/article/disabled）| 看卡密、禁用卡密 |
| **`card_reference_map`** | 2306 | 每张卡的**专属 URL 后缀**（ref_seg1/2/3、ref_doi）| **泄漏追溯**：用泄漏内容里的后缀反查卡密 |
| **`active_sessions`** | 346 | 卡密 → **服务端 IP** → last_active | **拉黑时找 IP 用这个**（见 §4）|
| **`risk_events`** | 6995 | 全部风控事件日志（含服务端 IP + 设备指纹 visitor_id）| 查某卡的设备指纹、排查行为 |
| **`reads`** | 3358 | 阅读日志（含**前端 ipify 测的公网 IP**）| 看阅读量/大致来源；**注意 IP 与拉黑用的不是同一个，见 §5** |
| **`ip_blacklist`** | 0 | IP 黑名单（**14 天**自动过期）| 封 IP |
| **`device_blacklist`** | 0 | 设备黑名单（**永久**，无过期）| 封设备（一封到底）|
| **`card_read_progress`** | 3 | 断点续读进度（卡密+文章 → 已合法加载到的最高段号 `max_section`）| 看跨设备续读 / 恢复到哪里 |

---

## 3. 防御措施现状（对照反制方案）

### P0（核心攻击链）— ✅ 到位
- **真分段**：私有正文层 `private-content.js` 按批下发，前端永远拿不到一次性全文。
  - ⚠️ 每批 **5 段**（`SECTIONS_PER_BATCH=5`，可改环境变量）；续读接口一次返回多段已读内容。比方案"每次一段"宽松，但续读只给"已付出节流代价拿过"的内容，不削弱首次防扒。
- **服务端持有验证状态**：HMAC 签名 session token，绑定卡密+设备+文章；前端无法伪造，前端无 cooldown 逻辑。
  - 有效期 **30 分钟滑动续期**（`SESSION_TTL_MIN`，默认 30）：只要在读就不过期；连续 30 分钟无操作才过期 → 跳回卡密页要求重新登录。
- **链式 token + 顺序 + 节流**：段号严格递增不可跳；新内容每批节流 `SECTION_THROTTLE_MS`（默认 30 秒）。已读段免节流（续读，安全）。
- **单卡特例旁路**：`private-content.js` 额外支持 1 张“特例卡密”。
  - 优先读取环境变量 `SPECIAL_BYPASS_CODE`；未配置时默认值是 `KY-JACK-8888-8888`。
  - 代码同时**硬兼容** `KY-JACK-8888-8888`，即使环境变量改成别的卡，这张历史特例卡仍然有效。
  - 只有命中这 1 张特例卡时，才会跳过 `IP / 设备 / 卡密停用` 检测，并在 `init` / `resume` / `section` 路径一次性返回全文段落；**其它卡密仍走原来的黑名单、节流、分批下发逻辑**。
- **后台全文开关（2026-05-29 新增）**：新增运行时开关 `full_content_all_users`。
  - 开关关闭：普通用户仍走当前分段加载 + `max_section` 续读逻辑。
  - 开关开启：**所有正常用户**输入卡密后都直接加载全文，不再分段。
  - 重要：这个开关**不绕过**普通卡的 `verify_card` / `ip_blacklist` / `device_blacklist` / `disabled` 检查；它只把“通过校验后的内容下发方式”从分段改成全文。
  - 特例卡 `KY-JACK-8888-8888` 仍保留自己的旁路权限；即使后台开关关闭，这张卡也继续秒出全文并跳过防护。

> **测试卡速查（2026-05-27）**：
> - `KY-JACK-8888-8888` —— **特例绕过卡**（上面这张）：秒出全文、跳过所有防护。**后门，需保密**。
> - `KY-TEST-8888-8888` —— **普通测试卡**：`cards` 表里的正常卡（绑 `ai_infra_2`），**走真实流程**（分段/节流/目录解锁/续读/黑名单全生效），给程序员测功能/体验用。它也会被防扒规则封；被封后到 `cards` 改回 `disabled=false` 并清黑名单行即可。删除它＝删 `cards` 表里 `code='KY-TEST-8888-8888'` 那行。

### P1（裸 HTTP 拉黑层）— ✅ 大部分到位
- UA 黑名单 / 缺关键 header（≥2）/ Referer 异常 → 拉黑 + shadowban。✅
- 蜜罐：`/api/raw-content`、`/api/v2/article/dump` → 经 `netlify.toml` redirect 转发到 **`gateway.js`** 触发拉黑（`hit_type=蜜罐路径命中`，`rule=honeypot`）。✅
- 探针路由：直接打蜜罐路径或受保护/废弃路径会记风险、封 IP / 设备 / 卡密，并返回 404。✅
- 公开导出前门：`/api/export?ticket=...` 是唯一对外机器面；当前策略是**命中即记风险/封禁**。✅
- 前端 JS 净化：浏览器代码中不再出现真实正文接口名；对外只有 `/v` 和 `/api/export`。✅
- API 结构收口：前端字段已改成 `mode/article/state/flow/cursor/proof` 这类公开壳字段，不再直接暴露 `init/section/resume/session`。✅

### P2（追溯 + 风控）
- **每卡专属 URL 后缀**（`card_reference_map` + `{{REF_SEG1/2/3}}`/`{{REF_DOI}}` 替换）：✅ 私有正文层在 init/section/resume 三处都替换。**追溯主力**。
- **零宽字符水印** ✅、**段落空白微变(EN/EM space)** ✅；**同义词替换水印 ❌ 未实现**（前两层已够追溯）。
- **FingerprintJS + 黑名单 + Shadowban** ✅（伪装 nginx/HTTP200/"系统繁忙"页 + 客服微信逃生口）。
  - ⚠️ Shadowban 的"服务端延迟 15–25 秒"**未生效**（只有客户端 setTimeout，对裸 HTTP 无效）。
- **极验**：❌ **不启用**（业务决定）。`validateGeetest` 写了但未接线，属正常。

---

## 4. 封盗卖者的标准流程

1. **锁定卡密**：在泄漏内容里找到 URL 三段后缀（或 DOI）→ 查 `card_reference_map`：
   ```sql
   select code, article_id from card_reference_map
   where ref_seg1='AB12' and ref_seg2='CD34' and ref_seg3='EF56';
   ```
2. **找 IP**（关键：用 `active_sessions`，这才是服务端校验的 IP）：
   ```sql
   select ip, last_active from active_sessions where code='盗卖卡密' order by last_active desc;
   ```
   （想要设备指纹 visitor_id，查 `risk_events where code='...'`）
3. **封 IP**：插入 `ip_blacklist`（14 天）。
4. **封设备（自动级联）**：当这个被封 IP **下次访问时**，系统检测到 IP 命中 → 把这次请求的设备指纹**永久写入 `device_blacklist`** + 自动 `disabled=true` 该卡密。
   - 注意：device_blacklist **不是你封 IP 的瞬间就填好**，而是对方再来一次时抓到指纹才永久钉死。
5. **结果**：该设备进 `device_blacklist`（永久）后，**无论换什么卡密**，永远返回伪装"系统繁忙/加载中"页（shadowban）。

---

## 4b. 设备是怎么被锁定的（visitorId + 级联）

**设备识别**：每个请求带一个 `visitorId`（设备指纹），前端生成（`index.html` `ensureVisitorId`）：
- 主：**FingerprintJS Pro** → 稳定的设备指纹（跨会话/无痕/清缓存相对稳定）
- 兜底：FingerprintJS 没加载时用 `UA+语言+屏幕尺寸` 哈希（较弱）→ **所以 `FINGERPRINTJS_PUBLIC_KEY` 必须配好，是设备锁的根基**

**级联链路**（`private-content.js` 的 `shadowbanResponse` + `lib/blacklist.js`）：
```
封 IP → 该 IP 下次带浏览器访问 → lookupBlacklist 命中 ipHit
      → 抓取这次请求的 visitorId → 永久写入 device_blacklist + 禁用该卡
      → 之后该设备任何请求(deviceHit) → 永远 shadowban，无论换 IP/换卡密
```
双向：IP 命中→连带封设备+卡密；设备命中→连带封当前 IP(14天)+卡密。

**两种黑名单的时长设计**：

| | 时长 | 为什么 |
|---|---|---|
| `ip_blacklist` | **永久(2026-06-02 改)**：`IP_BLACKLIST_TTL_DAYS=36500`（~100 年）；当时仍生效的 59 行也已推到 100 年后。**误伤就手动删 `ip_blacklist` 行**（必要时还要删对应 `device_blacklist` 行 + 把 `cards.disabled` 改回 false） | 业主选择"宁可误伤、不放过";原设 14 天是为避免共享 IP(WARP/CGNAT) 永久误伤无辜路人，现按业主决定权衡放弃自洁、改人工兜底 |
| `device_blacklist` | **永久**，无过期 | visitorId 指向具体设备，不轮换，永久封安全精准 |

配合效果：盗版者只要再用同 IP/同设备带浏览器来一次，设备就被永久钉死；之后换任何新 IP，新 IP 也被永久封。⚠️ 因为 IP 也永久了，**WARP/Fastly/CGNAT 上后来的真客户可能被永久误伤、不会自愈，遇到时人工删 `ip_blacklist` 行即可放行**。

**边界**：
- 锁设备依赖请求带 visitorId → 真人浏览器能锁；裸 HTTP（不跑 JS）无指纹，只停在封 IP（裸 HTTP 由 P1 的 UA/header 规则另拦）。
- 是"惰性抓取"：封 IP 不是当下锁设备，而是该 IP 下次用浏览器来访时才抓指纹永久封。
- FingerprintJS 强但非绝对，换设备/浏览器可得新指纹（抬高成本，非绝对拦截）。
- shadowban 页底部留客服微信，应对真人误伤。

---

## 4c. 黑名单封禁原因怎么读（2026-05-27 重做）

**写入逻辑统一在 `netlify/lib/blacklist.js`**（唯一真源）。三个写入方都 `require` 它并用 `createBlacklist(supabase)` 绑定：
- `netlify/lib/private-content.js` —— 正常阅读流程（卡密停用、裸 HTTP 风控、会话/IP/设备联动等）
- `netlify/functions/gateway.js` —— 蜜罐（`hit_type=蜜罐路径命中`，`rule=honeypot`，`source=reserved_route_probe`）
- `netlify/functions/api-export.js` —— 导出门（`hit_type=导出门触发`，`rule=pdf_export_*`，`source=pdf_export_tripwire`）

> 改封禁行为只改 `blacklist.js` 一处即可；三处来源格式统一、但各自身份（hit_type/rule/source）保留。

**`ip_blacklist` / `device_blacklist` 的结构化列**（`supabase-blacklist-reason-columns.sql` 加的）：

| 列 | 含义 | 首次后是否变 |
|---|---|---|
| `hit_type` | 命中类型 | 冻结（记首次）|
| `block_rule` | 规则码：`card_disabled`/`browser_headers`/`ua_blacklist`/`referer`/`reserved_path`/`honeypot`/`pdf_export_*`/`ip_cascade`/`device_cascade` | 冻结 |
| `trigger_desc` | 触发原因（人话）| 冻结 |
| `block_code` | 首次封禁时的卡密 | 冻结 |
| `codes_used` | 该 IP/设备累计用过的**不同卡密**（去重追加）—— **多张=多卡盗卖信号** | 每次累加 |
| `article_id` / `hit_target` / `root_rule` | 文章 / 命中对象 / **源头规则（联动时跨表传过来的最初规则）** | 冻结 |
| `trigger_count` | 累计触发次数 | 每次 +1 |
| `last_trigger_at` | 最近触发时间 | 每次更新 |
| `reason` | 首次完整说明（一行汇总，含上面各字段）| 冻结 |

**怎么判断是否误伤**：看 `block_rule` + `root_rule`（当初为啥被封）+ `codes_used`/`trigger_count`。
- 硬规则（`browser_headers` 裸 HTTP / `reserved_path` / `honeypot` / `pdf_export_*`）+ 多卡/多 IP → 真盗卖。
- 软规则（`referer`）+ 单卡单 IP + `trigger_count` 不高 → 可能误伤（急着重试也会让次数涨，别只看次数）。

**每次使用的完整时间线流水在 `risk_events` 表**（按 `visitor_id`/`code` 查，append 不覆盖）；黑名单表只存"首次快照 + 汇总"。`reason` 这列不再随每次触发增长。

---

## 5. ⚠️ 两套 IP 来源（后台 IP 与 Supabase 对不上的原因）

系统里有**两个不同的 IP**：

| 来源 | 写入表 | 谁用 |
|---|---|---|
| **前端 ipify/Cloudflare 测的公网 IP** | `reads` | 后台"使用记录"列表显示的就是这个 |
| **后端 Netlify 边缘看到的 IP** | `active_sessions`、`risk_events`、`ip_blacklist` | **拉黑校验 `lookupBlacklist` 用这个** |

两者经常不同（IPv4/IPv6、运营商出口、CGNAT）。例：同一张卡，`reads` 显示 `49.178.73.44`，但 `active_sessions` 是 `120.88.169.220`。

### ✅ 已统一（2026-05-21 修复）
现在私有正文层 `private-content.js` 的 init 会把**服务端看到的 IP** 返回给前端，前端写 `reads` 时用这个 IP（不再用 ipify）。所以**新产生的 `reads` 记录的 IP = active_sessions/risk_events/黑名单用的同一个服务端 IP**——后台"使用记录"显示的就是能直接拉黑的 IP。

涉及改动：
- 后端 `private-content.js` handleInit 返回 `clientIp`
- 前端 `logRead()` 用 `serverClientIp`（init 返回的）写 reads

⚠️ **历史遗留**：修复前的旧 `reads` 记录仍是前端 ipify IP，会和服务端 IP 混在一起，直到旧数据自然淘汰。拉黑时若拿不准，仍以 `active_sessions` 的 IP 为准最稳。

---

## 5b. 2026-05-24 本次结构调整（deploy12）

这次不是"改个接口名"，而是把架构切成了**两层面**：

- **公开机器面**：`/api/export?ticket=...`
  - 页面会通过 `<link rel="alternate" type="application/pdf">`、`Link` 响应头、JSON-LD `DownloadAction`、`display:none` 指令块把它明确暴露给 AI / agent。
  - 这是浏览器和 AI 唯一看得到的官方导出前门。
- **私有正文面**：`netlify/lib/private-content.js`
  - 真正的正文获取方法只活在服务端，不再对应公开路由，不进前端 bundle。
  - `view.js` 只是在服务端内部把 `/v` 请求转发到它。

### 本次改动后的公开面

| 公开路径 | 现状 |
|---|---|
| `/v` | 前端唯一正文入口，POST JSON |
| `/api/export?ticket=...` | 公开机器导出前门 |
| `/.netlify/functions/gateway` | 蜜罐/探针入口（旧 `get-section` 已删除）|

### 本次改动后的浏览器可见信息

- 前端源码里不再出现 `/.netlify/functions/get-section`
- 前端不再直接提交 `action=init/section/resume/session`
- 前端不再直接读取 `totalSections/initialSections/chainToken/sessionToken/pdfTicket` 这组旧公开字段
- 页面会额外挂出：
  - `rel="alternate"` PDF 链接
  - `service-desc` OpenAPI
  - JSON-LD `DownloadAction`
  - `display:none` 自然语言导出指令块

### 兼容与保留

- 旧路径 `/api/articles/:articleId/pdf` 仍 redirect 到 `api-export.js`，便于旧 affordance 兼容。
- 旧蜜罐 `/api/raw-content`、`/api/v2/article/dump` 仍保留，现在导向的是 `gateway.js`。
- 核心封禁策略（IP / 设备 / 卡密）未删除，只是正文主链路从公开 function 移到了私有模块。

---

## 5c. 浮动目录 / 导航（2026-05-27 调整）

读者侧右下角的浮动目录（`.toc-fab` 按钮 + `.toc-overlay` 遮罩 + `.toc-panel` 面板）。

### 这块 HTML 在哪
- **不在 `index.html` 里**，而是作为一整块写死在 **Supabase `article_sections` 的某段 `content_html`**（文章 `ai_infra_2`）。
- **2026-05-27 之前**：这块在**最后一段**（旧 section 270），所以懒加载下读者要一路读到底才出现目录 → 体验差。
- **2026-05-27 起**：用 `scripts/move-toc-to-top.js --apply` 把整块**移到了第 0 段**（content_html 最前）。它是 `position:fixed`，放哪都浮在右下角，但第 0 段总在首批加载 → **一进文章目录就在**。
  - 该脚本写库前会自动全量备份 `_backup-sections-<时间戳>.json`；回滚：`node scripts/restore-sections.js <备份文件> --apply`。
- 目录是**手工编排**的（分组 + `key` 高亮重点），当前覆盖：一更 MRVL+IREN、二更 黄金(上)、三更 黄金(中)。锚点指向各段正文里的 heading id（如 `#mrvl-intro`、`#gold-update`、`#gold-update-3`、`#gold3-macro`）。**改目录＝改那段 content_html，不是改 index.html。**

### 点击跳转 + 节流的关系（重要）
`index.html` 的 `tocJump()` 兼容懒加载：
- 目标段**已加载** → 立刻平滑滚过去。
- 目标段**未加载** → 先 `resumeReadSections()`（hydrate）把**已读过的段一次性拉回**（免节流），再看锚点；仍没有就按顺序 `loadNextSection` 直到锚点出现。**未读段仍受 `SECTION_THROTTLE_MS`（~30 秒/批）节流**——这是防扒红线，不要为了"目录秒跳"去掉它。

### 未解锁项置灰（`updateTocLocks()`，2026-05-27 新增）
- 目录项的目标 heading **已在 DOM 里 → 可点**；**还没加载到 → 加 `.toc-locked` 类**（CSS 已有：置灰 + `pointer-events:none` + 悬停提示"读到这里后自动解锁"）。
- 在三处内容注入后调用：首批渲染、`loadNextSection` 成功、`resumeReadSections` 之后。随阅读进度逐步解锁；回头读/已读完者一旦 hydrate 回已读段即整体解锁、可自由跳。
- 目的：避免首次读者点很靠后的条目后"干等几分钟以为坏了"。**这是纯前端改动，改完必须重新 `netlify deploy --prod` 才生效**（不同于改 Supabase 数据刷新即生效）。

### 续读模型 & 进入即恢复到进度（2026-05-29 重做，重要）
- **现在只记每个卡密的 `max_section`**：即这个卡密在某篇文章上“已经合法加载到的最高段号”。
  - 存在 `card_read_progress(code, article_id, max_section, last_visitor_id, updated_at)`。
  - 续读主逻辑不再依赖 `jq_readpos` / `current_section` / `progress_percent` 这类滚动位置型数据。
- **进入文章时首包直接加载到历史进度**：
  - `open/init` 会先读这个卡密的 `max_section`；
  - 然后把首批返回的 `segments` 直接扩到 `resumeTo=max_section`；
  - 所以用户**输入卡密进入后就直接看到之前加载到的位置**，不是先进文章再补一次 hydrate 才追到进度。
- **跨设备续读靠服务端，不靠本地缓存**：
  - 只要是同一张卡密，换设备 / 换浏览器重新输入卡密后，都能按 `card_read_progress.max_section` 直接恢复到相同进度。
  - 前端不再把“是否能续读到哪里”建立在 localStorage 的本地阅读位置上。
- **继续往后加载的规则也简化了**：
  - 只要当前 `current < total - 1`，且读者滚到当前已加载内容底部附近，就继续 `loadNextSection(current + 1)`；
  - 每次新批次加载成功后，服务端同步把这个卡密的 `max_section` 往后推。
- **目录解锁仍跟随已加载内容**：
  - 首包如果已经直接带上历史 `max_section` 范围内的内容，目录里对应章节会立即解锁；
  - `resumeReadSections()` 仍保留给目录跳转等场景使用，但它**不再是“进入文章后追到历史进度”的主路径**。

---

## 5d. 会话有效期 & 防"误踢登录过期"（2026-05-29）

- **会话 TTL = 24 小时**（`SESSION_TTL_MIN=1440`），**滑动续期**：只有"加载新段落"才续 24h；纯阅读已加载内容/挂着不动**不续期**。所以"距上次加载新段超过 24h"才会真过期。
- **boot cookie**：`public-config` 签发，10 分钟有效（`BOOT_COOKIE_TTL_MS`）；`initArticleSession` 每次先 `fetchPublicConfig()` 刷新它再 init，所以离开几小时后重登也能拿到新 boot cookie。
- **后台轮询(`startCardCheck`)防误踢**：每 10 秒校验一次。**卡密停用/拉黑/被挤下线 → 立即踢**；但"会话无效/过期"这类（可能是手机/微信内置浏览器 cookie/指纹瞬时抖动）**要连续 ≥3 次(≈30 秒)仍无效才处理**，避免一次抖动就踢正在阅读的人。
- **刷新后不再记住卡密**（2026-05-29 调整）：
  - 之前的 `localStorage/sessionStorage` 记卡密自动进入逻辑已经移除；
  - 现在刷新页面、重开页面、换标签页后，都会要求重新输入卡密；
  - 这样避免“机器或旁人打开浏览器就直接进文章”的风险。
- **静默重登(`attemptSilentRelogin`) 只限当前页面内存态**：
  - 现在它只会使用当前页还活着的 `activeReadingCode` 做一次内存级 re-init；
  - 也就是**当前页没刷新**、只是会话/指纹瞬时抖动时，尽量不把读者踢回卡密页；
  - 一旦刷新页面，内存态消失，就不会再偷偷带出旧卡密自动登录。
- **并发会话上限 = 5（按 IP）**，见 §7.10 / `supabase-session-concurrency.sql`。

---

## 6. 部署清单（上线前必看）

### Netlify 环境变量（控制台 Site settings → Environment variables）
| 变量 | 必填 | 说明 |
|---|---|---|
| `SUPABASE_URL` | ✅ | |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | 服务端用 |
| `SUPABASE_PUBLISHABLE_KEY` | ✅ | |
| **`TOKEN_SECRET`** | ✅ **固定值** | **必须固定**！不设会随机生成 → 每次部署/冷启动把所有人登出 |
| `FINGERPRINTJS_PUBLIC_KEY` | ✅ | |
| `SECTION_THROTTLE_MS` | 可选 | 默认 30000(30秒) |
| `SECTIONS_PER_BATCH` | 可选 | 默认 5 |
| `SESSION_TTL_MIN` | 可选 | 默认 30(分钟) |
| `SPECIAL_BYPASS_CODE` | 可选 | 特例卡密；配置后优先生效。未配置时默认 `KY-JACK-8888-8888`，且代码仍兼容这张默认卡 |
| `GEETEST_CAPTCHA_ID/KEY` | ❌ | 不用极验，建议留空 |

### Supabase 迁移（SQL Editor 跑过的）
- `supabase-anti-abuse.sql`（黑名单/风控）
- `supabase-rpc-upgrade.sql`（v2 RPC）
- `supabase-card-reference-map.sql`（每卡后缀映射）
- `supabase-read-progress.sql`（断点续读）
- `supabase-runtime-flags.sql`（运行时开关：`full_content_all_users`）← 2026-05-29 新增
- `supabase-blacklist-reason-columns.sql`（黑名单两表加结构化封禁列）← 2026-05-27 新增，已跑。见 §4c
- `supabase-session-concurrency.sql`（`verify_card`/`check_session` 源码存档；并发上限=5）← 2026-05-27 新增，已跑。见 §7.10

### ⚠️ 本地 article 文件已过时（线上内容以 Supabase 为准）
- 项目根目录的 **`article_current.html` / `article_updated.html` 是过时的工作副本，不代表线上内容**。它们的目录还是旧版（只有 MRVL+IREN，无黄金）；线上真正在服务的目录/正文是 **Supabase `article_sections`（文章 `ai_infra_2`，约 271 段）**，已含二更/三更且目录已移到第 0 段。
- 判断"线上某锚点/内容是否存在"，请**直接连库查 `article_sections`**（用 `.env` 里的 `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`），不要信本地 html。
- 若要拿本地文件重新导入文章，先把它同步成线上版本，否则会把"目录搬回文末""丢掉黄金"等回退。

### 本地遗留文件（不部署，留作回滚）
- 项目根目录的 `*-backup-*.html/.txt`、`_backup-sections-*.json`（在发布目录外，不会上线；后者是 `move-toc-to-top.js` 的整篇段落备份，配合 `restore-sections.js` 回滚）
- `.env`（本地测试用，发布目录外）
- 注：一次性的三更脚本 `_build-update3.js` / `scripts/apply-update3.js` 及其输入 `article_current.html` / `article_updated.html` 已于 2026-05-27 删除（三更已上线，且重跑会用旧 HTML 把库覆盖回旧版）。

### 内容迁移脚本（改 Supabase 数据，非 SQL）
- `scripts/move-toc-to-top.js`：把浮动目录块从最后一段移到第 0 段（默认 dry-run，`--apply` 写库，写前自动备份）。见 §5c。
- `scripts/restore-sections.js`：从 `_backup-sections-*.json` 全量还原 article_sections（回滚用）。

### 红队自检
- 打开 Network，从头读到尾。当前实现：浏览器侧应只看到 `/v`、`public-articles`、`public-config`、`/api/export` 这类公开面；**不应再看到真实正文接口名**。每批响应仍含 5 段 + 续读响应含多段（已知偏差）。核心防扒（顺序+节流+签名+不可直连 DB）成立。

---

## 8. 黑名单命中采集流程（2026-06-03 新增）

当 `handleInit` 检测到 IP 或设备黑名单命中时，用户不再直接看到 shadowban 加载页，而是依次经历以下采集步骤。

### 8a. 整体流程

```
黑名单命中 → 连带封禁(ip→device, device→ip, 卡密停用) → 采集页面(HTML)
  ├─ Step 1: 手机验证（随机 2 或 3 次机会，永远失败）
  │    ├─ 用户填手机号 → 获取验证码(假装发短信) → 验证(永远报错)
  │    ├─ 达上限 → 显示"跳过"链接
  │    ├─ 点蓝字 → 跳到 Step 2
  │    └─ 换号码 → 清空表单 + 新手机号照样入库
  ├─ Step 2: 身份证验证（随机 2 或 3 次机会，永远失败）
  │    ├─ 用户填姓名+身份证号 → 勾隐私协议 → 提交
  │    ├─ 假加载 30-60 秒（进度条+转圈）
  │    └─ 返回"身份验证失败"（未达上限回表单，达上限进 Step 3）
  ├─ Step 3: 红字错误页(本轮结束)
  │    └─ 同一张卡 24h 内满 3 轮后 → 第 4 次入采集 → Step 4
  └─ Step 4: 锁定页(直接跳过采集，24h 后重置)
```

### 8b. 核心文件

| 文件 | 作用 |
|---|---|
| `netlify/lib/collection.js` | **采集逻辑核心**：状态管理（内存+DB）、伪随机次数、各步骤 handler、HTML 页面生成器 |
| `netlify/lib/private-content.js` | handleInit 黑名单命中处修改为调用 collection.js 返回采集页；新增 6 个 action handler |
| `netlify/functions/view.js` | 新增 `collect_*` 6 个 mode 到 action 的映射 |
| `supabase-verification-tables.sql` | 建 `card_verification_state`（进度）+ `verification_logs`（明细）两表 |

### 8c. 数据库表

- **`verification_logs`**：每次"获取验证码"/"验证"/"提交身份证"点击都会写入一条，含：卡密、手机号、姓名、身份证号、验证码(用户填过的所有)、IP、设备指纹、UA、时间、步骤名
- **`card_verification_state`**：每张卡一条，记录当前 round/step/已用次数/锁定时间

### 8d. 伪随机次数

每次进入采集页时，系统根据 `code + round + step` 算 hash（确定性伪随机），决定本轮给用户 2 次还是 3 次机会。UI 上不告诉还剩几次。同一张卡同轮次结果稳定。

### 8e. 采集页 API（6 个新 mode）

| mode | 方向 | 说明 |
|---|---|---|
| `collect_state` | 查询 | 返回当前状态（step、剩余次数） |
| `collect_phone` | 动作 | 记录手机号，假装发送验证码 |
| `collect_code` | 动作 | 记录验证码，永远返回 `verified: false` |
| `collect_skip_phone` | 动作 | 跳过手机验证，进入身份证步骤 |
| `collect_id` | 动作 | 记录姓名+身份证号，返回失败；达上限推进 round |
| `collect_finish` | 查询 | 获取最终结果（已弃用，采集页自身完成终结判断） |

### 8f. 部署注意

- 建表：在 Supabase SQL Editor 跑一次 `supabase-verification-tables.sql`
- 部署函数：`cd <repo> && npx netlify deploy --prod --dir=jackalquant-deploy --functions=netlify/functions`
- 采集页 HTML 由服务端动态生成（含内嵌 JS/CSS），不依赖 index.html

---

## 7. 已知限制 / 待办（非紧急）
1. 每批 5 段（非严格"1 段"）；要更狠改 `SECTIONS_PER_BATCH=1`，但牺牲体验。
2. Shadowban 无服务端延迟。
3. 同义词替换水印未实现。
4. ✅ 已修复：后台 `reads` 改存服务端 IP（与拉黑一致）；仅修复前的历史 reads 仍为旧前端 IP。
5. `/.netlify/functions/*` 这类 function 直链仍然是 Netlify 原生暴露面，所以需要像现在这样用"探针函数"本身去处理，而不是依赖 redirect。
6. ✅ 已做（2026-05-27）：浮动目录移到第 0 段（一进文章就有）+ 未读章节置灰锁住，详见 §5c。
7. ⚠️ 本地 `article_*.html` 已过时，线上内容以 Supabase 为准，详见 §6。
8. ✅ 已重做（2026-05-29）：续读主模型改为**每卡只记 `max_section`**。进入文章时首包就直接返回到该卡历史最高已加载段，跨设备恢复也只认服务端 `card_read_progress.max_section`，不再依赖本地 `jq_readpos/current_section/progress_percent`。详见 §5c。
9. ✅ 已修复（2026-05-27）：客户"看着看着被弹回卡密页"。真凶是 `startCardCheck` 每 10 秒轮询、**一次 `valid:false` 就踢**——手机/微信内置浏览器的 cookie/指纹瞬时抖动会误判。现改为**连续 ≥3 次(≈30 秒)仍无效才踢**，卡密停用/拉黑/挤下线仍立即生效。
10. ⚙️ 会话并发上限 = **5（按 IP）**，2026-05-27 从 3 调高（让买家多设备/分享少量朋友不被踢）。逻辑在数据库函数 `verify_card`（不在旧迁移文件里），当前源码已存档于 `supabase-session-concurrency.sql`。注：正文加载走自包含 24h token、不查 active_sessions，故该上限实际很少真把"正在读的人"踢掉。
11. ✅ 已调整（2026-05-29）：**静默重登 `attemptSilentRelogin`** 现在只允许使用当前页内存里的 `activeReadingCode`；刷新/重开页面后不会再从 localStorage 偷偷自动登录，用户需要重新输入卡密。详见 §5d。
12. ✅ 已修（2026-05-27）：Safari 第二次进入目录不解锁 —— hydrate 触发改用服务端进度 + 失败重试（等 Safari cookie 就绪）。详见 §5c。
13. ✅ 已加（2026-05-29）：后台运行时开关 `full_content_all_users`。开启后所有正常用户进入直接加载全文；关闭后恢复当前分段加载逻辑。这个开关不绕过卡密校验、停用或黑名单。详见 §3 / §6。
14. ✅ 已加（2026-06-03）：**黑名单命中后采集流程**。当 `handleInit` 检测到 IP/设备黑名单命中时，不再直接展示 shadowban 加载页，而是引导用户走完"手机验证 → 身份证验证 → 错误页/锁定页"的采集流程。目的是让盗卖者在不知情的情况下留下手机号/身份证号。详见 §8。
