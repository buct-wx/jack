# 黑名单 `source` 种类与触发规则

> 基于当前代码实际实现整理。
> 适用范围：`ip_blacklist.source`、`device_blacklist.source`
> 最后核对：2026-05-26

---

## 1. 总览

当前黑名单表里会出现的 `source` 共有 4 种：

| source | 含义 | 主要入口 |
|---|---|---|
| `auto_blacklist` | 主链路里的自动拉黑 | `netlify/lib/private-content.js` |
| `auto_cascade` | 命中已有黑名单后的级联拉黑 | `netlify/lib/private-content.js` |
| `reserved_route_probe` | 命中旧蜜罐/保留探针路由 | `netlify/functions/gateway.js` |
| `pdf_export_tripwire` | 命中 PDF 导出探针 | `netlify/functions/api-export.js` |

说明：
- `source` 只写入 `ip_blacklist` 和 `device_blacklist`。
- `cards` 表会在部分场景被同步 `disabled=true`，但 `cards` 本身没有 `source` 字段。
- `risk_events.reason` 和黑名单表里的 `reason` 不是同一套字段，不要混看。

---

## 2. `auto_blacklist`

### 含义

主正文链路中的“通用自动拉黑”。

### 写入位置

- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:875)
- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:888)

### 触发规则

#### 2.1 卡密已被停用后，顺带拉黑当前 IP/设备

以下场景如果发现卡密已经是停用状态，会调用 `addToBlacklist()`，写入 `source='auto_blacklist'`：

- `init` 时卡密校验返回 `disabled`
  - [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:934)
- `section` 时实时检查发现卡密已停用
  - [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:1071)
- `resume` 时实时检查发现卡密已停用
  - [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:1181)
- `session` 时实时检查发现卡密已停用
  - [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:1252)

当前这几类的 `reason` 已统一为中文：
- `命中卡密黑名单+使用卡密{具体卡密}`

#### 2.2 `session` 校验时发现命中已有黑名单，补写当前访问侧

`handleSession()` 中如果 `lookupBlacklist()` 发现：
- 当前 IP 已在 `ip_blacklist`
- 或当前设备码已在 `device_blacklist`

则会再次调用 `addToBlacklist()`，把当前这一侧补写/刷新进黑名单，`source` 仍然是 `auto_blacklist`：

- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:1238)

当前 `reason`：
- 命中 IP 黑名单时：`命中IP黑名单+使用卡密{具体卡密}`
- 命中设备黑名单时：`命中设备黑名单+使用卡密{具体卡密}`

#### 2.3 命中请求合法性规则

主 handler 会对所有 `POST` 请求做 `checkRequestLegitimacy()`。
如果被判定为异常请求，会自动拉黑，`source='auto_blacklist'`：

- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:1361)

具体规则：

1. `ua_blacklist`
   触发条件：`User-Agent` 命中黑名单正则。
   典型匹配：`curl`、`wget`、`python-requests`、`python-httpx`、`go-http-client`、`PostmanRuntime`、`httpie` 等。
   代码： [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:847)

2. `missing_browser_headers`
   触发条件：关键浏览器请求头缺失达到 2 项。
   当前检查字段：
   - `sec-ch-ua`
   - `sec-fetch-mode`
   代码： [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:855)

3. `referer_anomaly`
   触发条件：请求带了 `Referer`，但主机名不在允许名单内。
   当前允许名单：
   - `jackalquant.com`
   - `www.jackalquant.com`
   - `graceful-snickerdoodle-1c68e8.netlify.app`
   代码： [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:860)

补充：
- 本地开发环境会跳过这套检查。
- 仅 `Referer` 缺失不会单独触发。

#### 2.4 命中保留/废弃路径

主 handler 在 very early stage 会检查是否访问了保留路径或废弃路径；一旦命中，直接自动拉黑，`source='auto_blacklist'`：

- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:1335)

当前纳入检查的路径：

- `/.netlify/functions/get-article-full`
- `/.netlify/functions/admin-export`
- `/api/raw-content`
- `/api/v2/article/dump`
- `/.netlify/functions/get-article`

这些命中后的 `reason` 格式当前是：
- `reserved_path: {具体路径}`

注意：
- 这里命中的 `/api/raw-content`、`/api/v2/article/dump` 走的是 `private-content.js` 里的“保留路径检查”时，`source` 会是 `auto_blacklist`
- 如果是经 Netlify redirect 直接打到 `gateway.js` 的旧蜜罐探针，则 `source` 会是 `reserved_route_probe`

#### 2.5 `auto_blacklist` 的副作用

调用这条通用拉黑函数时：

- 如果有 IP：写入或更新 `ip_blacklist`
- 如果有设备码：写入或更新 `device_blacklist`
- 如果有卡密：同步把 `cards.disabled=true`

代码：
- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:867)

---

## 3. `auto_cascade`

### 含义

命中已有黑名单后的“级联封禁”。

### 写入位置

- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:308)
- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:319)

### 触发规则

在 `shadowbanResponse()` 中，如果 `lookupBlacklist()` 发现已有黑名单命中：

- 命中 IP 黑名单：顺带把当前设备码永久写入 `device_blacklist`
- 命中设备黑名单：顺带把当前 IP 写入 `ip_blacklist`

代码：
- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:295)
- [private-content.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/lib/private-content.js:314)

当前 `reason`：
- IP 命中后级联封设备：`命中IP黑名单+使用卡密{具体卡密}`
- 设备命中后级联封 IP：`命中设备黑名单+使用卡密{具体卡密}`

副作用：
- 如果请求里带了卡密，会同步 `cards.disabled=true`

说明：
- 这类写入不是“首次判定异常”，而是“你已经在黑名单里了，因此把同次访问暴露出的另一侧身份也钉住”。

---

## 4. `reserved_route_probe`

### 含义

旧蜜罐/保留探针路由命中。

### 写入位置

- [gateway.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/gateway.js:84)
- [gateway.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/gateway.js:101)

### 触发规则

访问以下旧路径时，会经 redirect 进入 `gateway.js`，直接记风险并拉黑：

- `/api/raw-content`
- `/api/v2/article/dump`

相关路由：
- [netlify.toml](/Users/wangxiao/Desktop/jackalquant-deploy/netlify.toml:11)
- [netlify.toml](/Users/wangxiao/Desktop/jackalquant-deploy/netlify.toml:17)

执行结果：
- 记录 `risk_events.event_type='reserved_route_probe'`
- IP 写入 `ip_blacklist`
- 设备码写入 `device_blacklist`
- 卡密同步 `disabled=true`
- 返回 `404`

当前 `reason`：
- 有卡密时：`reserved_route_probe [卡密]`
- 无卡密时：`reserved_route_probe`

代码：
- [gateway.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/gateway.js:69)
- [gateway.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/gateway.js:129)

---

## 5. `pdf_export_tripwire`

### 含义

PDF 导出入口的探针拉黑。

### 写入位置

- [api-export.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/api-export.js:125)
- [api-export.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/api-export.js:142)

### 触发规则

访问 `/api/export` 时，若不是合法绑定浏览器会话，就会记风险；其中以下情况会直接拉黑，`source='pdf_export_tripwire'`：

1. 缺少 `ticket`
   - `pdf_export_missing_ticket`
2. `ticket` 无法解码或类型错误
   - `pdf_export_invalid_ticket`
3. `ticket` 已过期
   - `pdf_export_expired_ticket`
4. 请求中的 `articleId` 与 `ticket.aid` 不一致
   - `pdf_export_article_mismatch`
5. session cookie 与 `ticket.sid` 不一致
   - `pdf_export_session_cookie_mismatch`
6. export cookie 与 `ticket.xid` 不一致
   - `pdf_export_nonce_cookie_mismatch`

代码：
- [api-export.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/api-export.js:173)
- [api-export.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/api-export.js:220)

### 不会直接拉黑的情况

如果 `ticket` 本身合法，只是当前产品策略不允许导出，会走：
- `pdf_export_bound_session_disabled`

这个分支会记 `risk_events`，但 `shouldBlacklist=false`，因此不会写入黑名单表。

代码：
- [api-export.js](/Users/wangxiao/Desktop/jackalquant-deploy/netlify/functions/api-export.js:196)

### 副作用

一旦进入需要拉黑的分支：
- 写 `ip_blacklist`
- 写 `device_blacklist`
- 若能解析出卡密，则同步 `cards.disabled=true`

---

## 6. 快速判断表

| 你看到的 source | 代表什么 |
|---|---|
| `auto_blacklist` | 主链路自己判你异常，或发现你这张卡/当前会话已经黑了，于是自动补拉黑 |
| `auto_cascade` | 你已经命中过黑名单，系统顺手把同次请求暴露出的另一侧身份也封了 |
| `reserved_route_probe` | 命中了旧蜜罐/保留探针路由 |
| `pdf_export_tripwire` | 命中了 PDF 导出探针 |

---

## 7. 当前实现里的一个细节

`/api/raw-content`、`/api/v2/article/dump` 这两类旧路径，理论上可能出现两种 `source`：

- `reserved_route_probe`
  - 走 `gateway.js` 时出现
- `auto_blacklist`
  - 走 `private-content.js` 的 `reserved_path` 检查时出现

这不是数据错乱，而是当前代码里存在两套入口都能处理“旧路径命中”。

如果后面希望后台统计更干净，可以再统一成单一入口或单一 `source`。
