# JackalQuant 付费文章站 — 给接手者 / Claude 的导航

付费文章站，核心是**防扒**：正文存 Supabase、分段+节流+签名下发，前端只是外壳。
**动手前先读 `DEFENSE-OVERVIEW.md`**（架构、数据表、拉黑流程、IP 坑、部署清单全在那）。

## 关键事实
- **线上文章内容 = Supabase 表 `article_sections`**（文章 id `ai_infra_2`，约 271 段）。
  ⚠️ 根目录的 `article_current.html` / `article_updated.html` 是**过时本地副本**，不代表线上，别信它判断线上内容。要确认就连库查。
- **前端**：`jackalquant-deploy/index.html`（注意是嵌套同名子目录，那才是 Netlify 发布目录）。
- **正文/防扒真逻辑**：`netlify/lib/private-content.js`（私有模块，不是公开路由）。公开入口只有 `/v` 和 `/api/export`。
- **黑名单写入逻辑**：统一在 `netlify/lib/blacklist.js`（private-content / gateway / api-export 三处共用）。改封禁原因/列只改这一处。两表结构化列的**解读 & 排查 SQL 见 `BLACKLIST-COLUMNS-GUIDE.md`**（DEFENSE §4c 也有摘要）；每次使用流水在 `risk_events` 表。
- **`TOKEN_SECRET` 必须是固定值**，否则每次部署把所有人登出。
- **测试卡**：`KY-TEST-8888-8888`（普通卡，走真实流程，测功能用）；`KY-JACK-8888-8888`（特例绕过卡，秒出全文跳过所有防护，**后门保密**）。详见 DEFENSE §3。
- **会话并发上限**：同卡最多 **5 个并发（按 IP）**，逻辑在数据库函数 `verify_card`，源码存档 `supabase-session-concurrency.sql`（改并发数改里面的 `>= 5`）。
- **"看着看着被踢"** 是 `startCardCheck` 轮询误踢，已改为连续 ≥3 次无效才踢 + **静默重登**（会话 24h 内提前失效就用记住的卡密悄悄续上、不弹卡密页，`attemptSilentRelogin`）。会话 TTL=24h(滑动续期，只在加载新段时续)。详见 DEFENSE §5d。

## 改动后怎么生效
- 改 **Supabase 数据**（正文、目录块位置等）→ **刷新即生效**，不用部署。
- 改 **前端/函数代码** → 必须重新部署：
  ```bash
  cd <repo>
  npx netlify deploy --prod --dir=jackalquant-deploy --functions=netlify/functions
  ```

## 改 Supabase 内容的脚本（都先 dry-run，再 `--apply`，写前自动备份）
- `scripts/move-toc-to-top.js` — 浮动目录块在段落间搬位置（见 DEFENSE §5c）
- `scripts/restore-sections.js` — 从 `_backup-sections-*.json` 全量还原 article_sections（回滚）
- 备份文件 `_backup-sections-*.json` + `restore-sections.js <文件> --apply` 可回滚
- （注：一次性三更脚本 `_build-update3.js` / `apply-update3.js` 及 `article_*.html` 已删除，见 UPDATE3-GOLD-HANDOFF.md 顶部说明）

## 浮动目录（2026-05-27 改）
- 目录整块 HTML 写死在 **section 0 的 content_html**（不是 index.html），`position:fixed`，一进文章就有。
- 未读到的章节在目录里**置灰不可点**（`updateTocLocks()` + CSS `.toc-locked`），随阅读进度解锁。
- 点目录跳转走 `tocJump()`：已读段秒跳，未读段仍按 `SECTION_THROTTLE_MS` 节流加载——**别为了秒跳去掉节流，那是防扒红线**。
- 细节见 `DEFENSE-OVERVIEW.md` §5c。
