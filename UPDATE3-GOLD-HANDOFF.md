# 三更（黄金·中）上线 — 程序员交接文档

> ⚠️ **历史归档（2026-05-27）**：三更已上线完成。本文涉及的一次性脚本 `_build-update3.js`、`scripts/apply-update3.js` 及输入文件 `article_current.html`、`article_updated.html` **已删除**——它们已过时（库里内容更新过，如目录已移到第 0 段），重跑会用旧 HTML 把库覆盖回旧版。本文仅作"当时怎么做的"历史记录，**勿照其步骤重跑**。线上内容现以 Supabase `article_sections` 为准。

> 本次改动：给文章 `ai_infra_2`（《2026 AI 基建里的两个高弹性成长股》）新增「三更：聪明的配置和交易黄金（中）」，并搬运/调整参考文献。
> 完成时间：2026-05-25。改动**只写了 Supabase 数据库，没有改任何代码、没有 Netlify 部署**。
> 配套先读：`DEFENSE-OVERVIEW.md`（架构全貌）、`CARD_REFERENCE_MAP_GUIDE.md`（水印追溯）。

---

## 0. 一句话结论

正文活在 Supabase 的 `article_sections` 表，前端每次请求实时读取。**改库即时生效，不需要 `netlify deploy`**。本次三更就是直接写库上线的。

---

## 1. 这次到底改了什么

| # | 改动 | 落在哪 |
|---|---|---|
| 1 | 新增三更正文（五个坑 + 影响金价的五因子：实际利率/央行买盘/地缘/财政通胀·相关性断裂/美元 + Overall 交易启示） | `article_sections` 新增 8 段 |
| 2 | 把二更开头的「参考资料」区**整块搬到三更** | 二更段删除 + 三更段新增 |
| 3 | 参考文献调整：删 BlackRock（旧钓鱼文献）；新增 Baur & McDermott（真实）；新增 Arslanalp/IMF 并**做成新钓鱼文献** | 三更参考文献段 |
| 4 | 二更段尾的「下一更预告」文案改顺为「以下为三更 …」 | 原二更尾段 |
| 5 | 顶部刊头 banner / 总字数（约 37,300 字）/ 更新日期（三更 5.25）同步 | 刊头段 `#0` |
| 6 | 首页卡片 `excerpt`：日期行加「三更 5.25」、字数行更新、主题行加「黄金配置与交易」 | `articles.excerpt` |
| 7 | 右下角浮动目录新增「三更」分区（2 个跳转项） | 文末目录段 |

---

## 2. 关键架构事实（改正文前必须知道）

1. **渲染只读 `article_sections`**。前端拿到每段 `content_html` 后直接 `innerHTML` 进 slot。`title` 字段**不渲染成正文标题**——刊头、各级标题、目录全都写在 `content_html` 里。`title` 仅作管理/进度元数据。
2. **`articles.content_html` 不参与渲染**，只是一份可读主副本（本仓库根目录的 `article_updated.html` 就是它的同步源）。改它不影响线上。
3. `article_sections` 主键 = `(article_id, section_index)`，**没有 `id` 列**。更新/删除要用这两个字段定位。
4. 表里的 HTML 是**压缩格式**（如 `style="margin:28px 0 36px 0;padding:0;"`），和 `content_html` 的缩进版不同——脚本里做替换**要用正则，别用精确长字符串**。
5. **`section_index` 必须从 0 连续、无缺口**。服务端批次/链式 token 取段用的是**数组下标**（`allSections[i]`），依赖「下标 == section_index 值」这个不变量。空段要保留 `is_active=true` 占位，**不要留缺口、不要靠 inactive 制造间隔**。
6. 固定语义段：`#0` = 刊头（vol/meta/标题/subhead/最新更新 banner + 开篇）；文末段 = 免责声明 + 浮动目录。
7. 水印替换在**服务端按段**进行（`netlify/lib/private-content.js` 的 `resolveArticleTemplates`），把 `{{REF_SEG1/2/3}}`、`{{REF_VOL}}`、`{{REF_ISSUE}}`、`{{REF_PP_START}}`、`{{REF_PP_END}}`、`{{REF_DOI}}` 替换成该读者卡密对应的值（取 `card_reference_map`，查不到走 `buildLegacyReferenceValues` 兜底）。所以**正文里写占位符就行**。

---

## 3. 改动后的分段布局（article_id = ai_infra_2，共 271 段，index 0…270）

| index | 内容 |
|---|---|
| `0` | 刊头（含三更 banner、约 37,300 字、一更/二更/三更日期） |
| `1 … 249` | MRVL + IREN 正文（**未改**）；`#249` 尾部含二更头部（gold-update 锚点、二更标签、上篇标题、intro） |
| `250` | **空段**（原来是二更参考文献，已移除；保留 active 占位，无缺口） |
| `251 … 260` | 二更正文（聪明配置黄金·上） |
| `261` | 二更尾部预告（已改为「以下为三更 …」） |
| `262` | 三更头部：分隔线 `#gold-update-3` + 三更标签 + 标题「聪明的配置和交易黄金（中）」+ intro + 五个坑 |
| `263` | **参考资料 · References（三更，5 篇，含钓鱼文献）** |
| `264` | 宏观因素总览 `#gold3-macro` + 第一个因子：实际利率 |
| `265` | 第二个因子：央行与结构性买盘 |
| `266` | 第三个因子：地缘政治 / 制裁风险 |
| `267` | 第四个因子：财政、债务与周期通胀（相关性断裂） |
| `268` | Overall：实际利率分量下降 + 交易启示 |
| `269` | 第五个因子：美元 |
| `270` | 免责声明 + 浮动目录（含新增的三更分区） |

三更锚点：`#gold-update-3`（开头）、`#gold3-macro`（五因子正文）。

---

## 4. 参考文献与钓鱼文献（追溯机制）

三更参考文献区（`#263`）共 5 篇，URL 均带每卡水印（详见 `CARD_REFERENCE_MAP_GUIDE.md`）：

1. World Gold Council — 真实，`#sec-{{REF_SEG1}}`
2. Erb & Harvey《The Golden Dilemma》— 真实，`&fig={{REF_SEG2}}`
3. Bridgewater《All Weather Story》— 真实，固定后缀（无占位符）
4. Baur & McDermott《Is Gold a Safe Haven?》— 真实，`#sec-{{REF_SEG3}}`
5. **Arslanalp / IMF《Gold as International Reserves: A Barbarous Relic No More?》— 钓鱼文献（诱饵）**

**第 5 篇为钓鱼文献**：刊号、DOI、卷/期/页、URL 末尾全用占位符
`…Relic-No-More-{{REF_SEG1}}-{{REF_SEG2}}-{{REF_SEG3}}`、`IMF WP No. 2023/{{REF_DOI}}`、`Vol.{{REF_VOL}} Issue {{REF_ISSUE}} pp.{{REF_PP_START}}-{{REF_PP_END}}`、`DOI 10.5089/imf.{{REF_DOI}}`，按读者卡密替换成每卡唯一值。

**追溯（场景 A）**：拿到泄漏 URL 末尾三段（如 `0616-7394-3421`）→
```sql
select code, article_id from card_reference_map
where ref_seg1='0616' and ref_seg2='7394' and ref_seg3='3421';
```
返回的 `code` 即泄漏者卡密。（已实测：`0616-7394-3421` → `KY-JACK-8888-8888`，那张是特例旁路测试卡。）

---

## 5. 本次新增的工具（在 `scripts/` 与根目录）

| 文件 | 作用 |
|---|---|
| `_build-update3.js`（根目录） | 由 `article_current.html`（旧 content_html）生成 `article_updated.html`（新主文）：移除二更参考文献、插入三更、改 banner/字数 |
| `scripts/apply-update3.js` | 把三更写进 `article_sections`。**默认 dry-run（只读+本地备份+打印计划）**，加 `--apply` 才写库。逻辑：拆开文末段（teaser 留前、免责+目录移后）、插入三更 8 段、清空二更参考文献段、同步 `articles.content_html` |
| `scripts/restore-sections.js` | 从 `backups/` 里的备份 JSON 一键回滚 `article_sections`（`--apply` 实际执行） |

均复用 `import-md.js` 的 Supabase 套路，读 `.env.local` 的 `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`。
> 这些是**本地工作脚本**，在 Netlify 发布目录（`jackalquant-deploy/`）之外，不会被部署。

---

## 6. 备份与回滚

`backups/` 目录：
- `snapshot-after-update3-2026-05-25.json` — 三更上线**后**完整基线（271 段 + articles 行）
- `_backup-sections-2026-05-26T0426.json` — 三更上线**前**完整状态（262 段），全量回滚用
- `_backup-section0-*.html`、`_backup-section270-toc-*.html` — 刊头 / 目录单段备份

**回滚**（恢复到三更之前）：
```bash
node scripts/restore-sections.js backups/_backup-sections-2026-05-26T0426.json --apply
```
> 回滚只改 `article_sections`；`articles.content_html` 是非渲染副本，可忽略或手动用旧主文覆盖。

---

## 7. 下次更新正文怎么做（推荐流程）

以后再发「中→下篇」或别的更新，按这个流程最稳：

1. **取当前 content_html 主文**：从 Supabase `articles.content_html` 复制，存成根目录 `article_current.html`。
2. **改主文**：在 `article_current.html` 里写新内容（参考 `_build-update3.js` 的做法，或手改），生成 `article_updated.html`。
3. **写一个 apply 脚本**（照 `scripts/apply-update3.js`）：
   - 先 **dry-run**：读 `article_sections`、本地备份、打印「现有结构 + 计划」，不写库。
   - 重点确认：插入点、是否需要拆文末段、`section_index` 是否保持 0 起连续无缺口、含参考文献/免责声明/目录的段在哪。
   - 看无误后 `--apply` 写库。
4. **同步周边**：刊头段 `#0`（banner/字数/日期）、`articles.excerpt`（首页卡片三行）、文末目录段（加分区与跳转）。
5. **校验**：拉回线上 `article_sections`，确认段数、index 连续无缺口、新内容/锚点就位、无残留旧内容。
6. **不需要 deploy**。改完刷新页面即可（正文实时从库取；静态外壳如有缓存，硬刷新 Cmd+Shift+R）。

⚠️ 切记：**别随便重跑 `import-md.js`**——它按 `##` 重新分段会覆盖掉现有的细分段结构和这些直接改库的补丁（见 `DEPLOY-CHECKLIST.md`）。

---

## 8. 部署方式 & 安全（重要，别踩坑）

### 8.1 改正文 ≠ 部署
- **改正文/卡片/目录（写 Supabase）= 即时生效，不需要任何部署。** 本次三更就是这样上线的。
- **只有改代码时才部署**：动了 `netlify/functions/*`、`netlify/lib/*`、或静态外壳 `jackalquant-deploy/index.html`。

### 8.2 部署方式：推荐 CLI；网页拖拽根目录目前也安全（已实测）
推荐：在项目根目录跑
```bash
netlify deploy --prod
```
它读 `netlify.toml`（`publish = "jackalquant-deploy"`、`functions = "netlify/functions"`），**只发布 `jackalquant-deploy/` 子目录 + 部署函数**，根目录的密钥/备份/脚本不会被上传。

关于历史上"把整个根目录拖进 Netlify 网页版部署"：**实测安全**（2026-05-25 验证）——
- `https://jackalquant.com/.env` → 404、`/netlify.toml` → 404（根目录文件不可访问）
- `https://jackalquant.com/robots.txt` → 200（该文件在子目录里）

说明 **Netlify 拖拽部署有遵守 `netlify.toml`**：只把 `jackalquant-deploy/` 当网站根发布，根目录的 `.env`（含 `SUPABASE_SERVICE_ROLE_KEY`、`TOKEN_SECRET`）、`backups/`、脚本都**访问不到**，函数也正常部署。所以历史拖拽**没有泄密**。

即便如此仍建议改用 CLI，原因是更干净（不会把 `node_modules`/`backups`/`.env` 一并上传，更快、行为更确定）。拖拽时务必**保留根目录的 `netlify.toml`**——它就是只发子目录、不泄漏根文件的关键。

### 8.3 密钥与本地文件卫生
- **绝不提交 / 绝不部署**：`.env`、`.env.local`（含 service key、token secret）。`.gitignore` 已覆盖。
- Netlify 的环境变量在**控制台**配置（Site settings → Environment variables），不靠 `.env`；`.env` 只供本地脚本和 `netlify dev` 用。
- 根目录这些都是本地工作文件、已被 `.gitignore` 忽略、也在发布目录外：`article_current.html`、`article_updated.html`、`backups/`、`_backup-*`、`_build-*.js`。`scripts/` 里的脚本是可保留的工具。
- 若 service key 疑似泄漏：到 Supabase 控制台 **rotate（重置）service role key**，并更新 Netlify 环境变量 + 本地 `.env`。

---

## 9. 2026-05-26 修复：长时间不操作报错 + 免重输卡密（前端，需 deploy）

**症状**：长时间不操作后弹出网关错误页「Inactivity Timeout — Too much time has passed without sending any data for document」；刷新 / 离开再回来要重输卡密。

**根因**：
1. `callApi`（`index.html`）把**任何** `text/html` 响应都当 shadowban 伪装页 `document.write`，于是网关的超时 HTML 错误页被原样糊到屏幕。
2. `callApi` **没有客户端超时**，请求挂住只能干等网关吐错误页。
3. 会话恢复**强依赖内存变量 `activeSessionToken`**，页面刷新 / 手机标签被回收即丢；卡密只存 `sessionStorage`（关标签即失）。
4. `SESSION_TTL_MIN` **从未在 Netlify 配置**，服务端会话其实一直是 30 分钟（默认值）。

**修复（全部在 `jackalquant-deploy/index.html`）**：
- **A** `callApi` 只在 HTML 含 `系统繁忙`/`loadingState`（我们自己的伪装页标记）时才接管整页；其它 HTML 当 `NETWORK_TIMEOUT` 错误，不再糊屏。
- **B** `callApi` 加 `AbortController` 20s 超时。
- **C** `startCardCheck` 在 `document.hidden` 时暂停轮询。
- **D** 卡密存 `localStorage`（`jq_card_<articleId>` = `{code, ts}`），24h 内 `openArticle` 用存的卡密**静默 `initArticleSession` 重登**，不弹卡密页；阅读有进展 `touchSavedCard` 刷新 `ts`；卡密被停用/挤下线才 `clearSavedCard`。常量 `AUTO_RELOGIN_MS = 24h`。
- **配套** Netlify 环境变量设 `SESSION_TTL_MIN=1440`（服务端会话 24h），与前端免重输窗口对齐。

**部署**：`netlify deploy`（预览自测）→ 测好 → `netlify deploy --prod`。
