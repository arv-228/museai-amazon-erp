# muse专用的简单Amazon ERP

# A Simple Amazon ERP for Muse

> 发明人 / Inventor：[@arv-228](https://github.com/arv-228)

一个给 Muse 用的简单 Amazon ERP：管 listing、写草稿、调 SP-API 提交。用 Bun + TypeScript 写成，数据存在本地 SQLite。

A simple Amazon ERP built for Muse: manage listings, draft copy, and submit through SP-API. Written in Bun + TypeScript, with data stored in local SQLite.

## 把这套代码交给 Muse，你的个人 ERP 就跑起来了

不需要再买付费 ERP，也不需要自己懂代码、搭服务器。把这个仓库交给 Muse，告诉它你要一个自己的 Amazon ERP，Muse 会帮你自动安装、配置、运行起来：连上你自己的 SP-API 凭证，listing、草稿、提交、核对都在你自己的电脑上跑，数据和凭证不出本机。

## Hand this code to Muse — your personal ERP is up and running

No paid ERP, no coding, no server to set up. Give this repository to Muse and ask for your own Amazon ERP: Muse installs, configures and runs it for you. Connect your own SP-API credentials, and your listings, drafts, submissions and verification all run on your own machine — your data and credentials never leave it.

---

## 中文

### 这是什么

这是一个自用的 Amazon Haul ERP：把 listing 的标题、亮点、五点、描述、搜索词存在本地，改好先存草稿，确认后再通过 Amazon SP-API 提交到卖家后台。支持父体/子体（variation）结构、批量提交、提交后用 Catalog 回读核对。

### 功能

- Listing 列表：搜索、筛选、分页
- 草稿：标题、商品亮点、五点、产品描述、搜索词，先存草稿再发布
- AI 优化：按规则生成标题草稿（需人工对图核对）
- 提交：SP-API Listings Items API，PATCH 局部更新，只改文字字段
- 批量提交：默认每批 2 个、间隔 10 秒，可配置；失败跳过并汇总
- 核对：提交后用 Catalog 回读验证四个文字字段是否落地
- 设置：SP-API 连接（LWA Client ID / Client Secret / Refresh Token / Seller ID）

### 快速开始

```bash
bun install
bun run dev   # 或按 space.json 以 Muse space 方式运行
```

打开设置页，填入自己的 SP-API 凭证（LWA Client ID、Client Secret、Refresh Token、Seller ID），点「测试连接」。凭证只保存在本地数据库 `app.db` 的 Settings 表里，不会离开本机。

### 结构

```text
client/src/    前端（App.tsx、validate.ts 等）
server/src/    后端（actions.ts：全部 SP-API 动作；schema.ts）
drizzle/       数据库迁移（表结构，不含数据）
```

### 隐私说明

这份代码不含任何真实凭证和业务数据：卖家 ID、ASIN、SKU 等一律是 `REDACTED_*` 占位符或通用示例，使用前请填入自己的信息。数据库 `app.db`（全部 listing 数据和凭证）不在仓库里。

---

## English

### What is this

A self-use Amazon Haul ERP: listing titles, highlights, bullet points, descriptions and search terms live locally. Edits are saved as drafts first, then submitted to Seller Central through the Amazon SP-API. It supports parent/child (variation) structures, batch submission, and post-submit verification via Catalog read-back.

### Features

- Listing list: search, filter, pagination
- Drafts: title, highlights, bullets, description, search terms — draft first, publish after review
- AI optimize: generates title drafts under the listing rules (verify against product photos by hand)
- Submit: SP-API Listings Items API, PATCH partial update of the four text attributes only
- Batch submit: 2 per batch with a 10-second pause by default, configurable; failures are skipped and summarized
- Verify: after submitting, Catalog read-back checks the four text fields actually landed
- Settings: SP-API connection (LWA Client ID / Client Secret / Refresh Token / Seller ID)

### Quick start

```bash
bun install
bun run dev   # or run as a Muse space per space.json
```

Open Settings, enter your own SP-API credentials (LWA Client ID, Client Secret, Refresh Token, Seller ID) and click "Test connection". Credentials are stored only in the local database `app.db` (Settings table) and never leave your machine.

### Layout

```text
client/src/    Frontend (App.tsx, validate.ts, etc.)
server/src/    Backend (actions.ts: all SP-API actions; schema.ts)
drizzle/       Database migrations (schema only, no data)
```

### Privacy note

This code ships with no real credentials or business data: seller IDs, ASINs, SKUs and the like are `REDACTED_*` placeholders or generic examples — fill in your own before use. The database `app.db` (all listing data and credentials) is not in this repository.
