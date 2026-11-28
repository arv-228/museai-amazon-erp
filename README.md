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
- AI 优化：按下面的规则生成标题、亮点、五点、描述、搜索词草稿（生成后必须人工对着产品图逐条核对才能提交）
- 提交：SP-API Listings Items API，PATCH 局部更新，只改文字字段
- 批量提交：默认每批 2 个、间隔 10 秒，可配置；失败跳过并汇总
- 核对：提交后用 Catalog 回读验证四个文字字段是否落地
- 设置：SP-API 连接（LWA Client ID / Client Secret / Refresh Token / Seller ID）

### AI 优化规则

AI 生成文案时遵守 Haul 低价商城的规则和 Alexa 的公开建议，生成后必须人工对着产品图逐条核对：

**标题**
- 不超过 75 个字符（含空格）；款号放最后；白牌，不写品牌
- 信息顺序：款式/风格、产品类型、关键属性、颜色、尺寸、款号
- 父体和子体标题都要带完整尺寸（长 x 宽 x 高，英寸）；颜色不加括号
- 一个词最多出现两次（介词、冠词、连词除外）；不用 `! $? _ {} ^ ¬ ¦`；不用促销话术和主观词；用阿拉伯数字；Title Case（短介词、连词、冠词除外）
- 已有产品类型词不再加第二个；类型词与实物不符要改；过短标题要按规则扩充
- 产品类型词指背法/品类词（Crossbody、Shoulder、Tote 等），不是形状/款式词（Crescent、Dumpling、Flap 等）
- 动物纹词绝不和 Leather 同放标题；snakeskin 在全文改用 snake-print；搜索词里的 faux leather 可以保留

**商品亮点（Highlights）**
- 仅在标题不足 75 字符时显示；不超过 125 字符；逗号分隔的短语，不写完整句子
- 以属性事实为主，加一两句真实用途/风格提示；不重复标题核心词
- 不写价格/促销词、无依据的宣称（真皮、防水、耐用、什么都能装）、未经核实的容量、品牌、关键词堆砌、链接
- 尺寸可以同时出现在标题和亮点里

**五点（Bullet Points）**
- 每条一个意思，短大写标签 + 一句话；标准 5 条：(1) 材质与结构（含开合方式）(2) 尺寸与能装什么 (3) 肩带与背法 (4) 风格与外观 (5) 使用场合；4 条扎实好过 5 条重复
- 不写价格/促销词、无依据的宣称、不重复标题、不堆关键词

**产品描述**
- 80–150 词；结构：开头（类型/材质/颜色/风格）、尺寸与背法、用途与风格、护理提示（Colors may vary slightly from the photos.）
- 只写真实用途；送礼场景仅在合适时写

**搜索词**
- 空格分隔；写可见文案里没有的同义词（purse/handbag/shoulder bag/cross body）、真实风格词、适量场合词、颜色+材质组合、拼写变体、真实尺寸词
- 不写品牌、价格、主观词、其他品类词（小斜挎包不写 backpack/tote/wallet/luggage）；款号不写（已在标题里）
- 与可见字段有重叠可以接受（关键词+同义词写法，不按严格不重复改写）

**图片**
- 只有包包、纯白背景、PNG；不带道具、模特、场景物品

**价格与审核**
- 90 天内每件商品最多改价一次；审核期间不改价格、图片、标题
- 性价比核心门槛 40%（前 5%）；库存放 60 天以上可能收到移库通知
- 真空包装很关键，非真空/卷装可能让运费吃掉利润甚至亏损

注：Alexa 的建议是公开通用建议，不是亚马逊官方规则，不带权重，不保证排名或销量；Haul 模板的格式与上限以卖家后台为准。

### 隐私说明

这份代码不含任何真实凭证和业务数据：卖家 ID、ASIN、SKU 等一律是 `REDACTED_*` 占位符或通用示例，使用前请填入自己的信息。数据库 `app.db`（全部 listing 数据和凭证）不在仓库里。

---

## English

### What is this

A self-use Amazon Haul ERP: listing titles, highlights, bullet points, descriptions and search terms live locally. Edits are saved as drafts first, then submitted to Seller Central through the Amazon SP-API. It supports parent/child (variation) structures, batch submission, and post-submit verification via Catalog read-back.

### Features

- Listing list: search, filter, pagination
- Drafts: title, highlights, bullets, description, search terms — draft first, publish after review
- AI optimize: generates drafts for title, highlights, bullets, description and search terms under the rules below (verify against product photos by hand before submitting)
- Submit: SP-API Listings Items API, PATCH partial update of the four text attributes only
- Batch submit: 2 per batch with a 10-second pause by default, configurable; failures are skipped and summarized
- Verify: after submitting, Catalog read-back checks the four text fields actually landed
- Settings: SP-API connection (LWA Client ID / Client Secret / Refresh Token / Seller ID)

### AI optimization rules

Copy is generated under Amazon Haul's listing rules and Alexa's public advice, and must be checked against the product photos by hand before submitting:

**Title**
- Max 75 characters including spaces; model number last; white label, no brand
- Information order: style, product type, key attributes, colour, size, model number
- Parent and child titles both carry full dimensions (length x width x height, inches); no parentheses around the colour
- No word more than twice (prepositions, articles and conjunctions exempt); none of `! $? _ {} ^ ¬ ¦`; no promotional wording or subjective claims; Arabic numerals; Title Case (except short prepositions, conjunctions and articles)
- If a product-type word is already there, do not add a second one; change a type word that does not match the product in the photo; expand overly short titles under these rules
- Product-type words are carry/category words (Crossbody, Shoulder, Tote, etc.), not shape/style words (Crescent, Dumpling, Flap, etc.)
- Never put an animal-print word and Leather together in a title; use snake-print instead of snakeskin throughout the listing; faux leather in search terms is fine

**Highlights**
- Shown only when the title is under 75 characters; max 125 characters; comma-separated short phrases, not full sentences
- Mostly attribute facts, plus one or two short true use/style cues; do not repeat core words from the title
- No price/deal wording, unsupported claims (genuine leather, waterproof, durable, fits everything), unverified capacity, brands, keyword lists, or links
- Dimensions may appear in both the title and the Highlights

**Bullet points**
- One idea per bullet, short CAPS label + one sentence; standard 5: (1) material and build, including closure (2) size and what fits (3) strap and carry (4) style and look (5) use occasions; 4 strong bullets beat 5 repetitive ones
- No price/deal wording, unsupported claims, repeats of the title, or keyword lists

**Description**
- 80–150 words; structure: opening (type/material/colour/style), size and carry, use and style, care note ("Colors may vary slightly from the photos.")
- Only true uses; mention gifting only when it fits

**Search terms**
- Space-separated; synonyms not in the visible copy (purse/handbag/shoulder bag/cross body), true style words, occasion words in moderation, colour+material combos, spelling variants, true size words
- No brands, prices, subjective words, or other-category words (no backpack/tote/wallet/luggage for a small crossbody); no model number (already in the title)
- Overlap with visible fields is acceptable (keywords + synonyms approach, not a strict no-repeat rewrite)

**Images**
- The bag only, on a pure white background, PNG; no props, models, or scene items

**Pricing and review**
- At most one price change per item in 90 days; do not change price, image or title while under review
- Core value-for-money threshold is 40% (top 5%); stock held 60+ days may trigger a removal notice
- Vacuum packing is critical — non-vacuum or rolled packing can wipe out the margin or turn it into a loss

Note: Alexa's advice is general public advice, not Amazon's official rules; it carries no ranking weight and guarantees no rank or sales. Haul template formats and limits are as shown in Seller Central.

### Privacy note

This code ships with no real credentials or business data: seller IDs, ASINs, SKUs and the like are `REDACTED_*` placeholders or generic examples — fill in your own before use. The database `app.db` (all listing data and credentials) is not in this repository.
