# 部署 Checklist（deploy11 → Netlify）

最后更新：2026-05-21

---

## A. 本次会话完成的改动（汇总）

**前端体验**
- 进度条改为"当前位置 vs 全文"（懒加载下也准确）
- 去掉文章开头重复的标题/品牌横幅
- 首页卡片：去掉 MRVL/IREN、标题只一次、中间小节文字、横线下一更/二更日期 + 字数·阅读时间
- 文章不能一下拖到底（分段防护）；移动端文字尺寸修复（text-size-adjust）

**断点续读**
- 后端 `read_progress` 表 + `resume` 一次性接口（已读段免节流、瞬间拉回）
- "继续阅读"横幅跳到本设备上次阅读位置

**会话**
- 5 分钟 → 30 分钟滑动续期；过期跳回卡密页提示"登录过期"

**安全**
- 删 `get-article.js`（全文后门）、`get-section 2.js`（旧后门）、`index 2.html`（重复）
- `netlify.toml` 加 `/api/*` 蜜罐 redirect
- 后台 IP 统一：`reads` 改存服务端 IP（=拉黑用的 IP）

**内容（Supabase）**
- 二更引导文案改"向下滑动至文末"
- 目录加二更分区，并从最后一段搬到第 0 段（全程可用）+ 智能跳转

---

## B. 部署前：Netlify 环境变量（最关键）

Netlify → Site settings → Environment variables，值取本地 `.env.local`：

| 变量 | 必填 | 备注 |
|---|---|---|
| `SUPABASE_URL` | ✅ | |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | |
| `SUPABASE_PUBLISHABLE_KEY` | ✅ | |
| **`TOKEN_SECRET`** | ✅✅ | **必须固定值**！不配=每次部署登出所有人 |
| **`FINGERPRINTJS_PUBLIC_KEY`** | ✅✅ | 设备锁根基，必配 |
| `SECTION_THROTTLE_MS` | 可选 | 默认 30000(30秒) |
| `SECTIONS_PER_BATCH` | 可选 | 默认 5 |
| `SESSION_TTL_MIN` | 可选 | 默认 30(分钟) |
| `GEETEST_*` | ❌ | 不用极验，留空 |

---

## C. 部署前：Supabase 迁移（确认都跑过）

- [x] `supabase-anti-abuse.sql`
- [x] `supabase-rpc-upgrade.sql`
- [x] `supabase-card-reference-map.sql`
- [x] `supabase-read-progress.sql`（本次新增，已跑）

---

## D. 部署
把 `jackalquant-deploy11` 部署到 Netlify（替换旧站）。
- 发布目录 `jackalquant-deploy`，函数目录 `netlify/functions`（netlify.toml 已设）
- 根目录的 `.env`、`*-backup-*`、`*.md` 在发布目录外，不会对外服务

---

## E. 部署后验证

- [ ] 首页正常，卡片三行文字正确
- [ ] 真实卡密进文章：分段加载、有节流、右下角目录从一进去就在
- [ ] 目录点"二更"→ 跳到二更
- [ ] 会话：连续读不掉线；放 30 分钟不动再翻页 → 跳回卡密页"登录过期"
- [ ] 续读：读到中间→回主页再进→"继续阅读"跳回位置
- [ ] 蜜罐：访问 `https://域名/api/raw-content` → 查 `ip_blacklist` 多了你的 IP
- [ ] 重新部署一次，在读会话不被登出（验证 TOKEN_SECRET 固定）

---

## F. 日常维护
- 别随便重跑 `import-md.js`（会覆盖二更文案/卡片excerpt/目录/分段的直接改动）
- 封盗卖者：见 `DEFENSE-OVERVIEW.md` §4/§4b
- 拉黑 IP：后台显示的就是服务端 IP，可直接用；拿不准以 `active_sessions` 为准
