# Amazon Haul ERP — 代码导出（已脱敏）

导出日期：2026-11-27
来源：Muse 空间 `amazon-haul-erp`

## 包含内容

- `client/src/`、`client/index.html`、`client/build.mjs`、`client/tsconfig.json` —— 前端源码
- `server/src/`、`server/tsconfig.json` —— 后端源码（SP-API 调用、草稿/发布/提交等全部动作）
- `drizzle/` —— 数据库迁移（表结构，不含数据）
- `package.json`、`bun.lock`、`bunfig.toml`、`tsconfig.base.json`、`space.json`、`AGENTS.md`、`DATA-PLAN.md`（开发记录，已脱敏）、`icon.webp`

## 不包含内容

- `app.db` —— 全部 listing 数据以及 Settings 表里的 SP-API 凭证（LWA Client ID / Client Secret / Refresh Token）。凭证从未写进源码，一直只存在数据库里；数据库不在本次导出中。
- `node_modules/`、`.bun-cache/` —— 依赖缓存，`bun install` 可重装。
- `client/dist/`、`server/dist/`、`.space-build/` 等编译产物 —— 可由源码重新构建。
- `audits/`、`.harness/` —— 构建期诊断文件，与运行代码无关。

## 脱敏处理（共 31 处，3 个文件，四轮核查）

以下信息已替换为 `REDACTED_*` 占位符或通用示例，原文不在导出包内：

第一轮（16 处）：

- 卖家 ID（Seller ID）—— `REDACTED_SELLER_ID`
- 卖家名 —— `REDACTED_SELLER_NAME`
- 开发者门户注册的应用名 —— `REDACTED_APP_NAME`
- 开发者支持 case 号 —— `REDACTED_CASE_NUMBER`
- ASIN（2 个）—— `REDACTED_ASIN`
- submissionId（1 个）—— `REDACTED_SUBMISSION_ID`
- SKU（3 处）—— `REDACTED_SKU`

第二轮核查追加（7 处）：

- 真实 SKU 示例（2 处，占位符里）→ 通用示例 `1000-Black`
- 颜色示例（2 处）→ `Black`
- 价格占位符（1 处）→ `9.99`
- 款号（1 处）→ `某款号`
- 目录描述（1 处）→ `a large Haul catalog`

四轮核查确认：卖家 ID（含片段）、公司名、店铺域名、应用名、case 号、UEI、人名、邮箱、ASIN（含大小写与独立 token）、submissionId、真实 SKU、款号、原价、目录数量，全部零残留。`bun.lock` 里的 base64 完整性哈希串含有形似 ASIN 的子串，那是 npm 包哈希的一部分，不是 ASIN，已逐个核对排除。本说明文件本身也不含任何原文值。

第三轮核查追加（7 处）：目录数量（批量耗时、容量说明、变更记录等处）→ 通用数字 200 或去掉数量词。

第四轮核查追加（1 处）：说明文件中的 listing 数量 → 去掉数量词。

源码中没有任何邮箱、凭证值、店铺链接。导出后已全量复查两轮。

## 刻意保留的

- 美国站 marketplace ID `ATVPDKIKX0DER`：这是亚马逊公开的美国站代号，所有美区卖家通用，不是你的私有信息，且代码靠它工作，所以保留。
- SP-API 的公开接口地址与路径（如 `sellingpartnerapi-na.amazon.com`、`/listings/2021-08-01/...`）：公开基础设施，非你的账户信息。

如需连这两项也去掉，请告诉我。

## 使用说明

- 凭据（LWA Client ID、Client Secret、Refresh Token）和卖家 ID 需由使用者在 ERP 的「亚马逊连接」设置里自行填入；代码里只有占位符，不含任何真实值。
- 收到代码的人需要用自己的亚马逊开发者应用与卖家授权重新连接，才能调用 SP-API。
