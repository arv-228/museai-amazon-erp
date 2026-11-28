// Amazon Haul ERP actions.
//
// These actions are both the web UI's backend and the AI interface: the
// user's assistant reads every ASIN's full info (text + all image slots)
// through listListings/getListing/exportListings, writes optimization
// results back as drafts (aiOptimize / saveDraft), and nothing reaches the
// "confirmed" state until the user publishes. Listings live in this
// artifact's database. SP-API: per the user's records, seller
// self-authorization was completed 2026-11-14, and the connection layer
// below (credential storage in the settings table, testConnection,
// read-only Catalog refresh) verifies the stored credentials against
// Amazon before anything counts as connected. Listings submission is
// wired through the same credential/token layer: resolveProductType
// determines the bag product type via the Product Type Definitions API,
// previewSubmit shows the exact PATCH body (JSON Patch partial update of
// the four text attributes) without calling Amazon,
// submitListing / submitReadyListings PATCH confirmed (syncStatus=ready)
// listings to the Listings Items API and record Amazon's submissionId,
// status and issues on the listing, and checkSubmissionStatus polls
// submission outcomes.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

export const IMAGE_SLOTS = [
  "MAIN",
  "PT01",
  "PT02",
  "PT03",
  "PT04",
  "PT05",
  "PT06",
  "PT07",
  "PT08",
] as const;

const fieldsShape = z.object({
  title: z.string(),
  highlights: z.string(),
  description: z.string(),
  bullets: z.array(z.string()).max(10),
  searchTerms: z.string(),
});
type Fields = z.infer<typeof fieldsShape>;

const imageOut = z.object({
  slot: z.string(),
  kind: z.string(),
  displayUrl: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  mimeType: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  aiNote: z.string().nullable(),
});
type ImageRow = typeof schema.listingImages.$inferSelect;
type ListingRow = typeof schema.listings.$inferSelect;

// ---------------------------------------------------------------------------
// Validation — the user's standing Haul listing rules.
// ---------------------------------------------------------------------------

const PROMO_WORDS = [
  "best seller",
  "best-selling",
  "top rated",
  "#1",
  "hot sale",
  "limited time",
  "free shipping",
  "discount",
  "sale price",
  "amazing",
  "perfect gift",
  "促销",
  "特价",
  "包邮",
  "爆款",
  "限时",
];
const BANNED_CHARS = ["!", "$", "?", "_", "=", "{", "}", "^", "¬", "¦"];

export function validateListing(
  fields: Fields,
  model: string,
  images: Pick<ImageRow, "slot" | "kind" | "mimeType" | "width" | "height">[],
): string[] {
  const issues: string[] = [];
  const title = fields.title.trim();
  if (!title) issues.push("标题为空");
  if (title.length > 75) issues.push(`标题 ${title.length} 字符，超过 75 上限`);
  if (model && title && !title.toLowerCase().includes(model.toLowerCase()))
    issues.push(`标题未包含款号 ${model}`);
  for (const ch of BANNED_CHARS) {
    if (title.includes(ch) || fields.highlights.includes(ch)) {
      issues.push(`标题/亮点含禁用字符「${ch}」`);
      break;
    }
  }
  const lowerAll = `${title} ${fields.highlights}`.toLowerCase();
  for (const w of PROMO_WORDS) {
    if (lowerAll.includes(w)) {
      issues.push(`含促销/主观词「${w}」`);
      break;
    }
  }
  // A word used more than twice in the title.
  const counts = new Map<string, number>();
  for (const tok of title.toLowerCase().split(/[^a-z0-9]+/)) {
    if (tok.length < 3) continue;
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  for (const [tok, n] of counts) {
    if (n > 2) {
      issues.push(`标题中「${tok}」重复 ${n} 次（上限 2 次）`);
      break;
    }
  }
  if (fields.highlights.length > 125)
    issues.push(`亮点 ${fields.highlights.length} 字符，超过 125 上限`);
  // Highlights must not repeat core title words.
  const titleWords = new Set(
    title.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4),
  );
  const overlap = fields.highlights
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && titleWords.has(t));
  if (overlap.length > 0)
    issues.push(`亮点与标题核心词重复：${[...new Set(overlap)].join(", ")}`);
  if (!fields.description.trim()) issues.push("长描述为空");
  const main = images.find((i) => i.slot === "MAIN");
  if (!main) issues.push("缺主图（MAIN）");
  else {
    if (main.width != null && main.height != null) {
      if (main.width !== main.height) issues.push("主图不是 1:1");
      if (main.width < 2000 || main.height < 2000)
        issues.push(`主图尺寸 ${main.width}×${main.height}，低于建议的 2000×2000`);
    }
    if (main.kind === "upload" && main.mimeType !== "image/png")
      issues.push("主图建议用 PNG 格式");
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Row helpers
// ---------------------------------------------------------------------------

function parseBullets(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function fieldsOf(row: ListingRow): Fields {
  return {
    title: row.title,
    highlights: row.highlights,
    description: row.description,
    bullets: parseBullets(row.bullets),
    searchTerms: row.searchTerms,
  };
}

async function resolveImage(ctx: Ctx, row: ImageRow) {
  return {
    slot: row.slot,
    kind: row.kind,
    displayUrl:
      row.kind === "url"
        ? row.url
        : row.blobKey
          ? await ctx.blobs.getUrl(row.blobKey)
          : null,
    sourceUrl: row.kind === "url" ? row.url : null,
    mimeType: row.mimeType,
    width: row.width,
    height: row.height,
    aiNote: row.aiNote,
  };
}

async function snapshotOf(ctx: Ctx, listingId: number, note: string) {
  const db = ctx.db<typeof schema>();
  const [listing] = await db
    .select()
    .from(schema.listings)
    .where(eq(schema.listings.id, listingId));
  if (!listing) return;
  const imgs = await db
    .select()
    .from(schema.listingImages)
    .where(eq(schema.listingImages.listingId, listingId));
  await db.insert(schema.listingVersions).values({
    listingId,
    note,
    snapshot: JSON.stringify({
      fields: fieldsOf(listing),
      meta: {
        sku: listing.sku,
        model: listing.model,
        color: listing.color,
        status: listing.status,
        price: listing.price,
        currency: listing.currency,
      },
      images: imgs.map((i) => ({
        slot: i.slot,
        kind: i.kind,
        url: i.url,
        blobKey: i.blobKey,
        mimeType: i.mimeType,
        width: i.width,
        height: i.height,
        aiNote: i.aiNote,
      })),
    }),
  });
}

async function touchListing(
  ctx: Ctx,
  listingId: number,
  extra: Partial<ListingRow> = {},
) {
  const db = ctx.db<typeof schema>();
  const [cur] = await db
    .select()
    .from(schema.listings)
    .where(eq(schema.listings.id, listingId));
  if (!cur) return;
  await db
    .update(schema.listings)
    .set({
      ...extra,
      updatedAt: new Date(),
      // A confirmed listing that changes goes back to "draft" (unconfirmed).
      syncStatus:
        extra.syncStatus ??
        (cur.syncStatus === "ready" ? "draft" : cur.syncStatus),
    })
    .where(eq(schema.listings.id, listingId));
}

const okResponse = z.object({ ok: z.literal(true) });
type Ok = z.infer<typeof okResponse>;

// ---------------------------------------------------------------------------
// AI optimize core, shared by the single-listing aiOptimize action and any
// batch caller: reads the listing's full current info (all text fields plus
// every image slot's metadata), runs inference under the user's Haul rules,
// and stores the result as a pending AI draft (replacing any previous draft).
// It NEVER touches the saved fields — only publishDraft does.
// ---------------------------------------------------------------------------

const aiOptimizeResponse = z.object({
  draftId: z.number(),
  asin: z.string(),
  sku: z.string(),
  newTitle: z.string(),
  rationale: z.string(),
});
type AiOptimizeResult = z.infer<typeof aiOptimizeResponse>;

async function runAiOptimize(ctx: Ctx, id: number): Promise<AiOptimizeResult> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.listings)
    .where(eq(schema.listings.id, id));
  if (!row) throw new Error(`aiOptimize: no listing with id ${id}`);
  const imgs = await db
    .select()
    .from(schema.listingImages)
    .where(eq(schema.listingImages.listingId, id));
  const cur = fieldsOf(row);
  const imageSummary = IMAGE_SLOTS.map((slot) => {
    const img = imgs.find((i) => i.slot === slot);
    if (!img) return `${slot}: 无图`;
    const dims = img.width && img.height ? `${img.width}×${img.height}` : "尺寸未知";
    return `${slot}: ${img.kind === "url" ? "链接图" : "上传图"} ${dims}${img.aiNote ? `，AI检查：${img.aiNote}` : ""}`;
  }).join("\n");
  const result = await ctx.inference.complete(
    [
      `优化下面这个亚马逊 Haul 商品的刊登内容。款号：${row.model || "(未填)"}，颜色：${row.color || "(未填)"}，SKU：${row.sku || "(未填)"}，售价：${row.price != null ? `${row.currency} ${row.price}` : "(未填)"}。`,
      `当前标题：${cur.title || "(空)"}`,
      `当前亮点：${cur.highlights || "(空)"}`,
      `当前长描述：${cur.description || "(空)"}`,
      `当前五点：${cur.bullets.length ? cur.bullets.map((b, i) => `${i + 1}. ${b}`).join("；") : "(空)"}`,
      `当前搜索词：${cur.searchTerms || "(空)"}`,
      `图片现状：\n${imageSummary}`,
      "优化规则（必须全部遵守）：",
      "1. 标题必须保留款号，≤75 个字符，不用促销词、主观词和特殊符号，同一个词最多出现 2 次，尽量贴近商品本身，不要编造当前内容里没有的功能、材质或配件。",
      "2. 亮点（Product Highlights）≤125 个字符，英文逗号分隔的短语，不重复标题里的核心词，不用促销/主观表述。",
      "3. 长描述、五点、搜索词在现有内容基础上润色补全，只能使用现有文字能支持的信息；拿不准的内容不要写进去，改为放进 flags 提醒人工对图核对（例如描述提到的图案、配件在文字里互相矛盾时）。",
      "4. imageNotes：根据图片现状逐图位给出处理建议（如缺图、尺寸不足、白底不达标），只写有问题的图位。",
      "5. rationale 用中文简要说明这次改了什么、为什么。",
    ].join("\n"),
    {
      schema: z.object({
        title: z.string(),
        highlights: z.string(),
        description: z.string(),
        bullets: z.array(z.string()).max(8),
        searchTerms: z.string(),
        imageNotes: z.array(z.object({ slot: z.string(), note: z.string() })).max(9),
        flags: z.array(z.string()).max(6),
        rationale: z.string(),
      }),
      timeout_secs: 120,
    },
  );
  const rationale = [
    result.rationale,
    ...result.flags.map((f) => `需人工对图核对：${f}`),
  ]
    .filter(Boolean)
    .join("\n");
  await db
    .delete(schema.listingDrafts)
    .where(eq(schema.listingDrafts.listingId, id));
  const [draft] = await db
    .insert(schema.listingDrafts)
    .values({
      listingId: id,
      source: "ai",
      fields: JSON.stringify({
        title: result.title,
        highlights: result.highlights,
        description: result.description,
        bullets: result.bullets,
        searchTerms: result.searchTerms,
      }),
      imageNotes: JSON.stringify(result.imageNotes),
      rationale,
    })
    .returning({ id: schema.listingDrafts.id });
  if (!draft) throw new Error("aiOptimize: draft insert returned no rows");
  await touchListing(ctx, id, { syncStatus: "draft" });
  return {
    draftId: draft.id,
    asin: row.asin,
    sku: row.sku,
    newTitle: result.title,
    rationale,
  };
}

// ---------------------------------------------------------------------------
// SP-API connection layer.
//
// Per the user's records, self-authorization was completed in Seller Central
// on 2026-11-14: the "REDACTED_APP_NAME" app carries the Product Listing role and
// was authorized for seller REDACTED_SELLER_NAME (REDACTED_SELLER_ID). The ERP itself treats
// the connection as UNVERIFIED until testConnection passes with the stored
// credentials — that test, not the record, is what flips the connected flag.
// The user pastes the credential values into the ERP Settings UI himself;
// they are stored in the `settings` table and are NEVER returned by any
// action — getSettings reports only set/unset flags, and all error text is
// scrubbed of any credential substring before it leaves.
// ---------------------------------------------------------------------------

const SPAPI_KEY = {
  clientId: "spapi_client_id",
  clientSecret: "spapi_client_secret",
  refreshToken: "spapi_refresh_token",
  connected: "spapi_connected",
  lastTest: "spapi_last_test",
  // Cached LWA access token (server-side only, never returned by any action).
  // LWA access tokens live for an hour; caching one means a repeat
  // "测试连接" click skips the token exchange entirely and only makes the
  // single participations call — much less exposure to the slow/flaky
  // token endpoint that produced "The operation was aborted" failures.
  accessToken: "spapi_access_token",
  accessTokenExp: "spapi_access_token_exp",
} as const;

const NA_ENDPOINT = "https://sellingpartnerapi-na.amazon.com";
const US_MARKETPLACE_ID = "ATVPDKIKX0DER";

type SpApiConfig = {
  marketplace: string;
  sellerId: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  connected: boolean;
  lastTest: { ok: boolean; at: string; detail: string } | null;
  accessToken: string;
  accessTokenExpiresAt: number;
};

async function loadSpApiConfig(ctx: Ctx): Promise<SpApiConfig> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  let lastTest: SpApiConfig["lastTest"] = null;
  const raw = map.get(SPAPI_KEY.lastTest) ?? "";
  if (raw) {
    try {
      const v = JSON.parse(raw) as { ok?: unknown; at?: unknown; detail?: unknown };
      if (typeof v.ok === "boolean" && typeof v.at === "string" && typeof v.detail === "string")
        lastTest = { ok: v.ok, at: v.at, detail: v.detail };
    } catch { /* ignore malformed stored value */ }
  }
  const expRaw = Number(map.get(SPAPI_KEY.accessTokenExp) ?? "");
  return {
    marketplace: map.get("marketplace") ?? "US",
    sellerId: map.get("seller_id") ?? "",
    clientId: map.get(SPAPI_KEY.clientId) ?? "",
    clientSecret: map.get(SPAPI_KEY.clientSecret) ?? "",
    refreshToken: map.get(SPAPI_KEY.refreshToken) ?? "",
    connected: map.get(SPAPI_KEY.connected) === "1",
    lastTest,
    accessToken: map.get(SPAPI_KEY.accessToken) ?? "",
    accessTokenExpiresAt: Number.isFinite(expRaw) ? expRaw : 0,
  };
}

async function setSetting(ctx: Ctx, key: string, value: string) {
  const db = ctx.db<typeof schema>();
  await db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

function scrubSecrets(text: string, cfg: SpApiConfig): string {
  let out = text;
  for (const s of [cfg.clientSecret, cfg.refreshToken, cfg.clientId, cfg.accessToken]) {
    if (s && s.length >= 4) out = out.split(s).join("•••");
  }
  return out.slice(0, 500);
}

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs = 25_000,
): Promise<{ status: number; body: unknown }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch { /* non-JSON body */ }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

// fetchJson with exactly one retry on a thrown (network / abort) error.
// Amazon's token endpoint intermittently aborts a request from this network
// ("The operation was aborted" — the 2026-11-14 18:31 failure, which passed
// on a manual retry two minutes later); HTTP error statuses are NOT retried,
// they are real answers (e.g. 401 for bad credentials).
async function fetchJsonRetry(
  url: string,
  init: RequestInit,
  timeoutMs = 25_000,
): Promise<{ status: number; body: unknown }> {
  try {
    return await fetchJson(url, init, timeoutMs);
  } catch {
    await new Promise((r) => setTimeout(r, 800));
    return await fetchJson(url, init, timeoutMs);
  }
}

type TokenResult = { accessToken: string } | { error: string; httpStatus: number | null };

async function exchangeAccessToken(ctx: Ctx, cfg: SpApiConfig): Promise<TokenResult> {
  // Reuse the cached access token while it is still valid (60s safety
  // margin) — repeat test clicks then make only ONE Amazon call.
  if (cfg.accessToken && cfg.accessTokenExpiresAt > Date.now() + 60_000)
    return { accessToken: cfg.accessToken };
  let res: { status: number; body: unknown };
  try {
    res = await fetchJsonRetry("https://api.amazon.com/auth/o2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: cfg.refreshToken,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }).toString(),
    });
  } catch (e) {
    return {
      error: scrubSecrets(
        `连接令牌接口失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
        cfg,
      ),
      httpStatus: null,
    };
  }
  const body = res.body as {
    access_token?: unknown;
    expires_in?: unknown;
    error?: unknown;
    error_description?: unknown;
  } | null;
  if (res.status < 200 || res.status >= 300 || typeof body?.access_token !== "string") {
    const desc =
      typeof body?.error_description === "string"
        ? body.error_description
        : typeof body?.error === "string"
          ? body.error
          : `HTTP ${res.status}`;
    return { error: scrubSecrets(`令牌交换失败：${desc}`, cfg), httpStatus: res.status };
  }
  const expiresIn =
    typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  cfg.accessToken = body.access_token;
  cfg.accessTokenExpiresAt = Date.now() + expiresIn * 1000;
  await setSetting(ctx, SPAPI_KEY.accessToken, cfg.accessToken);
  await setSetting(ctx, SPAPI_KEY.accessTokenExp, String(cfg.accessTokenExpiresAt));
  return { accessToken: body.access_token };
}

function spApiErrorDetail(body: unknown, status: number): string {
  const b = body as { errors?: unknown } | null;
  if (Array.isArray(b?.errors)) {
    const parts = b.errors
      .map((e) => {
        const o = e as { code?: unknown; message?: unknown };
        return [o.code, o.message]
          .filter((x): x is string => typeof x === "string")
          .join(": ");
      })
      .filter(Boolean);
    if (parts.length) return parts.join("；");
  }
  return `HTTP ${status}`;
}

// ---------------------------------------------------------------------------
// Refresh from Amazon (Catalog API, read-only against Amazon).
//
// The ERP's rows were originally imported from files, so they drift from
// Seller Central. Refresh pulls the ASIN's current Catalog data (item name,
// product description, bullet points, generic keywords, and the image set
// MAIN + PT01–PT08 at the largest size per slot) and overwrites the saved
// fields/images with it. Before any overwrite the current state is
// snapshotted into version history ("从亚马逊刷新前备份"), and the result
// reports exactly which fields changed. Amazon is never written to.
// Fields Amazon's Catalog does not return for an ASIN (empty title /
// description / bullets, and Product Highlights, which Catalog does not
// expose) are left untouched rather than wiped.
// ---------------------------------------------------------------------------

type CatalogParsed = {
  title: string;
  description: string;
  bullets: string[];
  searchTerms: string;
  highlights: string;
  images: { slot: string; url: string; width: number | null; height: number | null }[];
};

async function fetchCatalogBody(
  ctx: Ctx,
  cfg: SpApiConfig,
  asin: string,
): Promise<{ body: unknown } | { error: string }> {
  const tok = await exchangeAccessToken(ctx, cfg);
  if ("error" in tok) return { error: tok.error };
  const url = `${NA_ENDPOINT}/catalog/2022-04-01/items/${encodeURIComponent(asin)}?marketplaceIds=${US_MARKETPLACE_ID}&includedData=attributes,summaries,images,productTypes&locale=en_US`;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: { status: number; body: unknown };
    try {
      res = await fetchJsonRetry(url, {
        headers: { "x-amz-access-token": tok.accessToken },
      });
    } catch (e) {
      return {
        error: scrubSecrets(
          `连接 SP-API 失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
          cfg,
        ),
      };
    }
    if (res.status === 429 && attempt === 0) {
      // Catalog throttling: back off once and try again.
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    if (res.status < 200 || res.status >= 300)
      return {
        error: scrubSecrets(`目录查询失败：${spApiErrorDetail(res.body, res.status)}`, cfg),
      };
    return { body: res.body };
  }
  return { error: "目录查询失败：亚马逊限流（429），重试后仍未成功" };
}

function parseCatalog(body: unknown): CatalogParsed {
  const b = body as {
    attributes?: unknown;
    summaries?: unknown;
    images?: unknown;
  } | null;
  const attrs =
    b?.attributes != null && typeof b.attributes === "object" && !Array.isArray(b.attributes)
      ? (b.attributes as Record<string, unknown>)
      : {};
  const attrValues = (key: string): string[] => {
    const raw = attrs[key];
    if (!Array.isArray(raw)) return [];
    return raw
      .map((e) => {
        const v = (e as { value?: unknown } | null)?.value;
        return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
      })
      .filter(Boolean);
  };
  const summaries = Array.isArray(b?.summaries)
    ? (b.summaries as Record<string, unknown>[])
    : [];
  const summary =
    summaries.find((s) => s["marketplaceId"] === US_MARKETPLACE_ID) ?? summaries[0];
  const summaryTitle =
    typeof summary?.["itemName"] === "string" ? (summary["itemName"] as string) : "";
  const title = attrValues("item_name")[0] ?? summaryTitle;
  const description = attrValues("product_description")[0] ?? "";
  const bullets = attrValues("bullet_point");
  const searchTerms =
    attrValues("generic_keyword")[0] ?? attrValues("generic_keywords")[0] ?? "";
  const highlights = attrValues("product_highlights").join(", ");
  // Images: one entry per variant (MAIN / PT01…) — keep the largest size.
  const byVariant = new Map<
    string,
    { url: string; width: number | null; height: number | null; area: number }
  >();
  if (Array.isArray(b?.images)) {
    for (const group of b.images as { images?: unknown }[]) {
      if (!Array.isArray(group?.images)) continue;
      for (const im of group.images as {
        variant?: unknown;
        link?: unknown;
        width?: unknown;
        height?: unknown;
      }[]) {
        if (typeof im?.variant !== "string" || typeof im?.link !== "string") continue;
        if (!(IMAGE_SLOTS as readonly string[]).includes(im.variant)) continue;
        const width = typeof im.width === "number" ? im.width : null;
        const height = typeof im.height === "number" ? im.height : null;
        const area = (width ?? 0) * (height ?? 0);
        const cur = byVariant.get(im.variant);
        if (!cur || area > cur.area)
          byVariant.set(im.variant, { url: im.link, width, height, area });
      }
    }
  }
  const images = IMAGE_SLOTS.filter((s) => byVariant.has(s)).map((s) => {
    const v = byVariant.get(s);
    return { slot: s, url: v?.url ?? "", width: v?.width ?? null, height: v?.height ?? null };
  });
  return { title, description, bullets, searchTerms, highlights, images };
}

const refreshResultShape = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  asin: z.string(),
  changedFields: z.array(z.string()),
  changes: z.array(
    z.object({
      field: z.string(),
      label: z.string(),
      before: z.string(),
      after: z.string(),
    }),
  ),
  imageCountBefore: z.number(),
  imageCountAfter: z.number(),
  refreshedAt: z.string(),
});
type RefreshResult = z.infer<typeof refreshResultShape>;

function truncForDiff(s: string): string {
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
}

async function refreshOneListing(
  ctx: Ctx,
  listingId: number,
  cfg: SpApiConfig,
): Promise<RefreshResult> {
  const db = ctx.db<typeof schema>();
  const refreshedAt = new Date().toISOString();
  const [row] = await db
    .select()
    .from(schema.listings)
    .where(eq(schema.listings.id, listingId));
  const fail = (error: string, asin = row?.asin ?? ""): RefreshResult => ({
    ok: false,
    error,
    asin,
    changedFields: [],
    changes: [],
    imageCountBefore: 0,
    imageCountAfter: 0,
    refreshedAt,
  });
  if (!row) return fail("商品不存在");
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken)
    return fail(
      "凭据未填完整：先在「亚马逊连接」设置里填入 Client ID、Client Secret 和 Refresh Token 并保存。",
      row.asin,
    );
  const fetched = await fetchCatalogBody(ctx, cfg, row.asin);
  if ("error" in fetched) return fail(fetched.error, row.asin);
  const remote = parseCatalog(fetched.body);
  const before = fieldsOf(row);
  const beforeImgs = await db
    .select()
    .from(schema.listingImages)
    .where(eq(schema.listingImages.listingId, listingId));

  // Only non-empty remote values overwrite; Amazon returning nothing for a
  // field must never wipe what the ERP already has.
  const next: Fields = {
    title: remote.title || before.title,
    highlights: remote.highlights || before.highlights,
    description: remote.description || before.description,
    bullets: remote.bullets.length ? remote.bullets : before.bullets,
    searchTerms: remote.searchTerms || before.searchTerms,
  };
  const fieldDefs: { key: keyof Fields; label: string; show: (f: Fields) => string }[] = [
    { key: "title", label: "标题", show: (f) => f.title },
    { key: "highlights", label: "商品亮点", show: (f) => f.highlights },
    { key: "description", label: "长描述", show: (f) => f.description },
    { key: "bullets", label: "五点", show: (f) => f.bullets.join("\n") },
    { key: "searchTerms", label: "搜索词", show: (f) => f.searchTerms },
  ];
  const changes: RefreshResult["changes"] = [];
  for (const def of fieldDefs) {
    const b = def.show(before);
    const a = def.show(next);
    if (b !== a)
      changes.push({
        field: def.key,
        label: def.label,
        before: truncForDiff(b),
        after: truncForDiff(a),
      });
  }
  // Image sync: url-kind slots mirror Amazon exactly; a locally uploaded
  // image (kind=upload) is never overwritten or deleted by a refresh.
  const remoteSlots = new Map(remote.images.map((i) => [i.slot, i]));
  const uploadSlots = new Set(
    beforeImgs.filter((i) => i.kind === "upload").map((i) => i.slot),
  );
  let imagesChanged = false;
  for (const img of beforeImgs) {
    if (img.kind === "upload") continue;
    const r = remoteSlots.get(img.slot);
    if (!r || r.url !== img.url || r.width !== img.width || r.height !== img.height)
      imagesChanged = true;
  }
  for (const slot of remoteSlots.keys()) {
    if (uploadSlots.has(slot)) continue;
    if (!beforeImgs.some((i) => i.slot === slot)) imagesChanged = true;
  }
  const afterSlots = new Set<string>([
    ...uploadSlots,
    ...[...remoteSlots.keys()].filter((s) => !uploadSlots.has(s)),
  ]);
  const imageCountBefore = beforeImgs.length;
  const imageCountAfter = imagesChanged ? afterSlots.size : imageCountBefore;
  if (changes.length === 0 && !imagesChanged) {
    return {
      ok: true,
      error: null,
      asin: row.asin,
      changedFields: [],
      changes: [],
      imageCountBefore,
      imageCountAfter,
      refreshedAt,
    };
  }
  if (imagesChanged) {
    changes.push({
      field: "images",
      label: "图片",
      before: `ERP 里 ${imageCountBefore} 张`,
      after: `亚马逊 ${remote.images.length} 张（MAIN + PT01–PT08 取最大尺寸）`,
    });
  }
  await snapshotOf(ctx, listingId, "从亚马逊刷新前备份");
  if (changes.some((c) => c.field !== "images")) {
    await touchListing(ctx, listingId, {
      title: next.title,
      highlights: next.highlights,
      description: next.description,
      bullets: JSON.stringify(next.bullets),
      searchTerms: next.searchTerms,
    });
  } else {
    await touchListing(ctx, listingId, {});
  }
  if (imagesChanged) {
    for (const img of beforeImgs) {
      if (img.kind === "upload") continue;
      if (!remoteSlots.has(img.slot))
        await db.delete(schema.listingImages).where(eq(schema.listingImages.id, img.id));
    }
    for (const r of remote.images) {
      if (uploadSlots.has(r.slot)) continue;
      const existing = beforeImgs.find((i) => i.slot === r.slot);
      if (existing) {
        if (existing.url === r.url && existing.width === r.width && existing.height === r.height)
          continue;
        await db.delete(schema.listingImages).where(eq(schema.listingImages.id, existing.id));
      }
      await db.insert(schema.listingImages).values({
        listingId,
        slot: r.slot,
        kind: "url",
        url: r.url,
        width: r.width,
        height: r.height,
      });
    }
  }
  return {
    ok: true,
    error: null,
    asin: row.asin,
    changedFields: changes.map((c) => c.label),
    changes,
    imageCountBefore,
    imageCountAfter,
    refreshedAt,
  };
}

// ---------------------------------------------------------------------------
// Listings submission (SP-API Listings Items API 2021-08-01).
//
// Flow: resolveProductType asks the Product Type Definitions API which
// product type a bag is on the US marketplace (never guessed — the search
// result decides; HANDBAG wins when Amazon returns it) and stores the
// type plus the attribute constraints parsed from its JSON schema
// (generic_keyword max items / max length, required attributes, …) in the
// settings table. buildSubmitBody then maps a listing's SAVED fields onto
// that type exactly as stored — item_name = title, bullet_point = the
// saved bullets as an array (capitalised labels kept), product_description
// = description, generic_keyword = the saved search terms split into
// keyword chunks that respect the definition's maxItems / maxLength
// (overflow words are dropped and reported as warnings, never silently).
// Product Highlights is NOT submitted: it is not one of the four mapped
// attributes. Submissions go out as a PATCH partial update (JSON Patch,
// op "replace" on /attributes/<name> for exactly those four attributes):
// a PUT with requirements=LISTING makes Amazon validate the WHOLE product
// type and reject the submission for every other required attribute the
// ERP does not carry (the 2026-11-24 pilot came back INVALID with 26
// code-90220 "required attribute missing" errors), while a PATCH only
// replaces the named attributes on the existing listing and leaves
// everything already on Amazon untouched. previewSubmit returns that
// PATCH body without calling Amazon; submitListing PATCHes it for one
// listing; submitReadyListings PATCHes every syncStatus=ready listing in
// small batches (default 2 at a time with a 10s pause between batches —
// both configurable, never hard-coded); checkSubmissionStatus polls
// GET /listings/2021-08-01/submissions/{id}?marketplaceIds=… in its
// documented shape. NOTE (verified against the real account 2026-11-24):
// Amazon currently denies that operation for this app at the operation
// level — every request shape (with/without marketplaceIds, fresh or
// cached token, extra sellerId/headers) returns 403 "Access to
// requested resource is denied", a fake submissionId 403s too while a
// fake SKU on the items GET correctly 404s, and the same credentials
// read and write listing items fine. The operation is gated separately
// in the app's Amazon-side authorization, so when the poll is denied,
// checkOneSubmission falls back to reading the live listing back via
// getListingsItem and verifying whether the submitted values landed —
// see its comment for the full reasoning.
// Every outcome (submissionId, status, Amazon's issues, time) is recorded
// on the listing row itself. No credential value ever leaves the server:
// all error text goes through scrubSecrets.
// ---------------------------------------------------------------------------

const PRODUCT_TYPE_KEY = {
  name: "spapi_product_type",
  displayName: "spapi_product_type_display",
  resolvedAt: "spapi_product_type_resolved_at",
  constraints: "spapi_product_type_constraints",
} as const;

type KeywordRules = { maxItems: number; maxLength: number };
type ProductTypeInfo = {
  name: string;
  displayName: string;
  resolvedAt: string;
  genericKeyword: KeywordRules | null;
  requiredAttributes: string[];
  // Attributes the ERP submits, that the definition marks required — kept
  // for the preview so missing required attributes can be flagged.
  missingRequired: string[];
};

async function loadProductType(ctx: Ctx): Promise<ProductTypeInfo | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const name = map.get(PRODUCT_TYPE_KEY.name) ?? "";
  if (!name) return null;
  let genericKeyword: KeywordRules | null = null;
  let requiredAttributes: string[] = [];
  const raw = map.get(PRODUCT_TYPE_KEY.constraints) ?? "";
  if (raw) {
    try {
      const v = JSON.parse(raw) as {
        genericKeyword?: { maxItems?: unknown; maxLength?: unknown } | null;
        requiredAttributes?: unknown;
      };
      const gk = v.genericKeyword;
      if (
        gk &&
        typeof gk.maxItems === "number" &&
        typeof gk.maxLength === "number" &&
        gk.maxItems > 0 &&
        gk.maxLength > 0
      )
        genericKeyword = { maxItems: gk.maxItems, maxLength: gk.maxLength };
      if (Array.isArray(v.requiredAttributes))
        requiredAttributes = v.requiredAttributes.filter(
          (x): x is string => typeof x === "string",
        );
    } catch { /* malformed stored constraints: treat as unknown */ }
  }
  const submitted = ["item_name", "bullet_point", "product_description", "generic_keyword"];
  return {
    name,
    displayName: map.get(PRODUCT_TYPE_KEY.displayName) ?? name,
    resolvedAt: map.get(PRODUCT_TYPE_KEY.resolvedAt) ?? "",
    genericKeyword,
    requiredAttributes,
    missingRequired: requiredAttributes.filter((a) => !submitted.includes(a)),
  };
}

// Recursively finds the schema node for an attribute name anywhere in a
// product-type JSON schema document — definitions nest attribute schemas
// under allOf / $defs, not always at properties.<name>.
function findAttrNode(
  node: unknown,
  name: string,
  depth = 0,
): Record<string, unknown> | null {
  if (depth > 12 || node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findAttrNode(item, name, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const direct = obj[name];
  if (direct != null && typeof direct === "object" && !Array.isArray(direct))
    return direct as Record<string, unknown>;
  for (const value of Object.values(obj)) {
    const hit = findAttrNode(value, name, depth + 1);
    if (hit) return hit;
  }
  return null;
}

// Within an attribute schema node, finds the maxLength declared on its
// "value" property (items.properties.value.maxLength in the usual shape).
function findValueMaxLength(node: unknown, depth = 0): number | null {
  if (depth > 10 || node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findValueMaxLength(item, depth + 1);
      if (hit != null) return hit;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const value = obj["value"];
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    const ml = (value as Record<string, unknown>)["maxLength"];
    if (typeof ml === "number") return ml;
  }
  for (const child of Object.values(obj)) {
    const hit = findValueMaxLength(child, depth + 1);
    if (hit != null) return hit;
  }
  return null;
}

// Splits the saved search-terms string into generic_keyword values that
// respect the product type definition: at most maxItems values, each at
// most maxLength characters, split on word boundaries. Words that do not
// fit are reported, never silently dropped. When the definition's limits
// are unknown (schema fetch failed at resolve time), Amazon's long-standing
// generic_keyword defaults (5 × 250) are used and flagged in the warnings.
function splitGenericKeywords(
  searchTerms: string,
  rules: KeywordRules | null,
): { values: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const effective: KeywordRules = rules ?? { maxItems: 5, maxLength: 250 };
  if (!rules)
    warnings.push(
      "产品类型定义里 generic_keyword 的条数/长度上限未取得，暂按亚马逊通用的 5 条 × 250 字符拆分；建议重新查询产品类型核对",
    );
  const words = searchTerms.split(/\s+/).map((w) => w.trim()).filter(Boolean);
  const values: string[] = [];
  let cur = "";
  const dropped: string[] = [];
  for (const word of words) {
    const w = word.length > effective.maxLength ? word.slice(0, effective.maxLength) : word;
    if (w !== word) warnings.push(`搜索词「${word}」超过单条 ${effective.maxLength} 字符上限，已截断`);
    if (cur === "") {
      cur = w;
    } else if (`${cur} ${w}`.length <= effective.maxLength) {
      cur = `${cur} ${w}`;
    } else if (values.length + 1 < effective.maxItems) {
      values.push(cur);
      cur = w;
    } else {
      dropped.push(word);
    }
  }
  if (cur !== "") {
    if (values.length < effective.maxItems) values.push(cur);
    else dropped.push(...cur.split(" "));
  }
  if (dropped.length > 0)
    warnings.push(
      `搜索词超出产品类型上限（最多 ${effective.maxItems} 条、每条 ${effective.maxLength} 字符），以下词未包含：${dropped.join(" ")}`,
    );
  return { values, warnings };
}

// The PATCH body for patchListingsItem: one "replace" patch per
// attribute, addressed by its JSON Patch path. Only the four text
// attributes the ERP manages are patched; every other attribute already
// on the Amazon listing stays exactly as it is.
type SubmitBody = {
  productType: string;
  patches: {
    op: "replace";
    path: string;
    value: { value: string; marketplace_id: string }[];
  }[];
};

function buildSubmitBody(
  row: ListingRow,
  pt: ProductTypeInfo,
): { body: SubmitBody; warnings: string[] } {
  const fields = fieldsOf(row);
  const warnings: string[] = [];
  const attr = (value: string) => [{ value, marketplace_id: US_MARKETPLACE_ID }];
  const patches: SubmitBody["patches"] = [];
  const patch = (
    name: string,
    value: { value: string; marketplace_id: string }[],
  ) => patches.push({ op: "replace", path: `/attributes/${name}`, value });
  if (fields.title.trim()) patch("item_name", attr(fields.title));
  else warnings.push("标题为空，item_name 未包含");
  if (fields.bullets.length > 0)
    patch(
      "bullet_point",
      fields.bullets.map((b) => ({
        value: b,
        marketplace_id: US_MARKETPLACE_ID,
      })),
    );
  else warnings.push("五点为空，bullet_point 未包含");
  if (fields.description.trim())
    patch("product_description", attr(fields.description));
  else warnings.push("长描述为空，product_description 未包含");
  const kw = splitGenericKeywords(fields.searchTerms, pt.genericKeyword);
  warnings.push(...kw.warnings);
  if (kw.values.length > 0)
    patch(
      "generic_keyword",
      kw.values.map((v) => ({
        value: v,
        marketplace_id: US_MARKETPLACE_ID,
      })),
    );
  else if (fields.searchTerms.trim()) warnings.push("搜索词拆分后为空，generic_keyword 未包含");
  if (pt.missingRequired.length > 0)
    warnings.push(
      `产品类型定义还列有必填属性：${pt.missingRequired.join("、")}。本次是 PATCH 部分更新，只替换上面四个属性，不校验也不改动亚马逊上已有的其他属性，所以不需要带上它们`,
    );
  return {
    body: { productType: pt.name, patches },
    warnings,
  };
}

const submissionIssueShape = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.string(),
  attributeNames: z.array(z.string()),
});
type SubmissionIssue = z.infer<typeof submissionIssueShape>;

function parseSubmissionIssues(body: unknown): SubmissionIssue[] {
  const b = body as { issues?: unknown } | null;
  if (!Array.isArray(b?.issues)) return [];
  return b.issues.map((raw) => {
    const o = raw as {
      code?: unknown;
      message?: unknown;
      severity?: unknown;
      attributeNames?: unknown;
    } | null;
    return {
      code: typeof o?.code === "string" ? o.code : "",
      message: typeof o?.message === "string" ? o.message : "",
      severity: typeof o?.severity === "string" ? o.severity : "",
      attributeNames: Array.isArray(o?.attributeNames)
        ? o.attributeNames.filter((x): x is string => typeof x === "string")
        : [],
    };
  });
}

function parseStoredIssues(raw: string): SubmissionIssue[] {
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .map((raw2) => {
        const o = raw2 as Partial<SubmissionIssue> | null;
        if (!o || typeof o !== "object") return null;
        return {
          code: typeof o.code === "string" ? o.code : "",
          message: typeof o.message === "string" ? o.message : "",
          severity: typeof o.severity === "string" ? o.severity : "",
          attributeNames: Array.isArray(o.attributeNames)
            ? o.attributeNames.filter((x): x is string => typeof x === "string")
            : [],
        };
      })
      .filter((x): x is SubmissionIssue => x != null);
  } catch {
    return [];
  }
}

const submitResultShape = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  id: z.number(),
  asin: z.string(),
  sku: z.string(),
  submissionId: z.string().nullable(),
  status: z.string().nullable(),
  issues: z.array(submissionIssueShape),
  warnings: z.array(z.string()),
  submittedAt: z.string().nullable(),
});
type SubmitResult = z.infer<typeof submitResultShape>;

async function recordSubmission(
  ctx: Ctx,
  listingId: number,
  submissionId: string | null,
  status: string | null,
  issues: SubmissionIssue[],
  submittedAt: Date,
) {
  const db = ctx.db<typeof schema>();
  // Direct column update: deliberately NOT touchListing, which would flip
  // a ready listing back to "draft" — submitting must not change the
  // listing's content or its confirmed state.
  await db
    .update(schema.listings)
    .set({
      submissionId,
      submissionStatus: status,
      submissionIssues: JSON.stringify(issues),
      submittedAt,
    })
    .where(eq(schema.listings.id, listingId));
}

// Submits ONE listing to Amazon. Shared by submitListing (explicit id or
// "next ready"), the batch action, and safe to call from an external
// scheduler one listing at a time. `id === null` picks the next
// syncStatus=ready listing that has never been submitted (lowest id
// first); when the queue is drained it returns a "none" result instead of
// throwing, so a per-minute scheduler can call it blindly.
async function submitOneListing(
  ctx: Ctx,
  cfg: SpApiConfig,
  pt: ProductTypeInfo | null,
  id: number | null,
): Promise<SubmitResult> {
  const db = ctx.db<typeof schema>();
  const submittedAt = new Date();
  const base = {
    ok: false,
    error: null as string | null,
    id: 0,
    asin: "",
    sku: "",
    submissionId: null as string | null,
    status: null as string | null,
    issues: [] as SubmissionIssue[],
    warnings: [] as string[],
    submittedAt: null as string | null,
  };
  let row: ListingRow | undefined;
  if (id != null) {
    [row] = await db.select().from(schema.listings).where(eq(schema.listings.id, id));
    if (!row) return { ...base, error: "商品不存在" };
  } else {
    const ready = await db
      .select()
      .from(schema.listings)
      .where(eq(schema.listings.syncStatus, "ready"))
      .orderBy(schema.listings.id);
    row = ready.find((r) => r.submittedAt == null) ?? ready[0];
    if (!row)
      return { ...base, error: "没有 syncStatus=ready 的 listing 可提交（队列已空）" };
    if (row.submittedAt != null)
      return {
        ...base,
        id: row.id,
        asin: row.asin,
        sku: row.sku,
        submissionId: row.submissionId,
        status: row.submissionStatus,
        issues: parseStoredIssues(row.submissionIssues),
        submittedAt: row.submittedAt.toISOString(),
        error: "就绪 listing 都已提交过，没有下一个未提交的；要重提某个请带上它的 id",
      };
  }
  base.id = row.id;
  base.asin = row.asin;
  base.sku = row.sku;
  const fail = async (error: string): Promise<SubmitResult> => {
    const issues: SubmissionIssue[] = [
      { code: "", message: error, severity: "ERROR", attributeNames: [] },
    ];
    await recordSubmission(ctx, row.id, row.submissionId, "FAILED", issues, submittedAt);
    return {
      ...base,
      error,
      submissionId: row.submissionId,
      status: "FAILED",
      issues,
      submittedAt: submittedAt.toISOString(),
    };
  };
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken)
    return {
      ...base,
      error:
        "凭据未填完整：先在「亚马逊连接」设置里填入 Client ID、Client Secret 和 Refresh Token 并保存。",
    };
  if (!cfg.sellerId)
    return { ...base, error: "卖家 ID 未设置：先在「亚马逊连接」设置里填入卖家 ID 并保存。" };
  if (!pt)
    return {
      ...base,
      error: "产品类型尚未查询：先调用 resolveProductType（或在「亚马逊连接」里点「查询产品类型」）。",
    };
  if (!row.sku.trim())
    return fail("SKU 为空，无法提交（Listings 提交按 SKU 定位）");
  if (row.syncStatus !== "ready")
    return {
      ...base,
      error: `该 listing 尚未标记为待提交（当前状态 ${row.syncStatus}），先确认无误并标记 ready 再提交`,
    };
  const { body, warnings } = buildSubmitBody(row, pt);
  base.warnings = warnings;
  const tok = await exchangeAccessToken(ctx, cfg);
  if ("error" in tok) return fail(tok.error);
  const url = `${NA_ENDPOINT}/listings/2021-08-01/items/${encodeURIComponent(cfg.sellerId)}/${encodeURIComponent(row.sku)}?marketplaceIds=${US_MARKETPLACE_ID}`;
  let res: { status: number; body: unknown } | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await fetchJson(url, {
        method: "PATCH",
        headers: {
          "x-amz-access-token": tok.accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      return fail(
        scrubSecrets(
          `提交请求失败：${e instanceof Error ? e.message : String(e)}`,
          cfg,
        ),
      );
    }
    // Listings throttling: exactly one retry after a backoff on 429.
    if (res.status === 429 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 2000));
      res = null;
      continue;
    }
    break;
  }
  if (!res) return fail("提交失败：亚马逊限流（429），退避重试后仍未成功");
  if (res.status === 429)
    return fail("提交失败：亚马逊限流（429），退避重试后仍未成功");
  if (res.status < 200 || res.status >= 300)
    return fail(
      scrubSecrets(`提交失败：${spApiErrorDetail(res.body, res.status)}`, cfg),
    );
  const payload = res.body as { submissionId?: unknown; status?: unknown } | null;
  const submissionId =
    typeof payload?.submissionId === "string" ? payload.submissionId : null;
  const status = typeof payload?.status === "string" ? payload.status : null;
  const issues = parseSubmissionIssues(res.body);
  await recordSubmission(ctx, row.id, submissionId, status, issues, submittedAt);
  return {
    ...base,
    ok: true,
    submissionId,
    status,
    issues,
    submittedAt: submittedAt.toISOString(),
  };
}

const submissionStatusShape = z.object({
  id: z.number(),
  asin: z.string(),
  sku: z.string(),
  submissionId: z.string().nullable(),
  status: z.string().nullable(),
  issues: z.array(submissionIssueShape),
  error: z.string().nullable(),
  // Set when the submissions endpoint itself was denied by Amazon and
  // the outcome was instead verified by reading the live listing back:
  // explains what was checked, so the status shown is never mistaken
  // for a fresh submissions-API verdict.
  note: z.string().nullable(),
});
type SubmissionStatusResult = z.infer<typeof submissionStatusShape>;

async function checkOneSubmission(
  ctx: Ctx,
  cfg: SpApiConfig,
  row: ListingRow,
): Promise<SubmissionStatusResult> {
  const db = ctx.db<typeof schema>();
  const base: SubmissionStatusResult = {
    id: row.id,
    asin: row.asin,
    sku: row.sku,
    submissionId: row.submissionId,
    status: row.submissionStatus,
    issues: parseStoredIssues(row.submissionIssues),
    error: null,
    note: null,
  };
  if (!row.submissionId) return { ...base, error: "该 listing 还没有提交记录" };
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken)
    return {
      ...base,
      error:
        "凭据未填完整：先在「亚马逊连接」设置里填入 Client ID、Client Secret 和 Refresh Token 并保存。",
    };
  const tok = await exchangeAccessToken(ctx, cfg);
  if ("error" in tok) return { ...base, error: tok.error };
  const headers = { "x-amz-access-token": tok.accessToken };
  // The documented poll: GET /listings/2021-08-01/submissions/{id} with
  // the marketplaceIds query parameter that operation requires and the
  // LWA access-token header — the same credentials that submit fine.
  const url = `${NA_ENDPOINT}/listings/2021-08-01/submissions/${encodeURIComponent(row.submissionId)}?marketplaceIds=${US_MARKETPLACE_ID}`;
  let res: { status: number; body: unknown };
  try {
    res = await fetchJsonRetry(url, { headers });
  } catch (e) {
    return {
      ...base,
      error: scrubSecrets(
        `查询提交状态失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
        cfg,
      ),
    };
  }
  if (res.status >= 200 && res.status < 300) {
    const payload = res.body as { status?: unknown } | null;
    const status = typeof payload?.status === "string" ? payload.status : row.submissionStatus;
    const issues = parseSubmissionIssues(res.body);
    await db
      .update(schema.listings)
      .set({ submissionStatus: status, submissionIssues: JSON.stringify(issues) })
      .where(eq(schema.listings.id, row.id));
    return { ...base, status, issues };
  }
  if (res.status !== 403)
    return {
      ...base,
      error: scrubSecrets(
        `查询提交状态失败：${spApiErrorDetail(res.body, res.status)}`,
        cfg,
      ),
    };
  // 403 Unauthorized on the submissions operation. Verified 2026-11-24
  // against the real account: the denial is at the OPERATION level, not
  // the request shape — a fake submissionId gets the same 403 (while a
  // fake SKU on the items GET correctly 404s), fresh LWA tokens,
  // marketplaceIds, sellerId and JSON headers all change nothing, and
  // the same credentials read (getListingsItem) and write (PUT/PATCH
  // items) fine. Amazon gates submission-status retrieval separately
  // from the item operations in this app's current authorization; only
  // an Amazon-side fix (the app's role grant / seller re-authorization
  // in the Developer Console) can open it, so no request change here
  // can. Until then, fall back to the ground truth: read the live
  // listing back and check whether the submitted values actually landed
  // on Amazon — that answers the question the poll exists for (did the
  // submission take effect?) with real Amazon data, instead of echoing
  // the stored issues as if they were fresh.
  const deniedNote =
    "亚马逊的提交状态查询接口对这个应用返回 403（这个操作不在应用当前的授权范围内，要在开发者控制台给应用补上权限并让卖家重新授权后才能直查）。";
  const itemUrl = `${NA_ENDPOINT}/listings/2021-08-01/items/${encodeURIComponent(cfg.sellerId)}/${encodeURIComponent(row.sku)}?marketplaceIds=${US_MARKETPLACE_ID}&includedData=attributes`;
  let itemRes: { status: number; body: unknown };
  try {
    itemRes = await fetchJsonRetry(itemUrl, { headers });
  } catch (e) {
    return {
      ...base,
      error: scrubSecrets(
        `${deniedNote}改用读回 listing 核对也失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
        cfg,
      ),
    };
  }
  if (itemRes.status < 200 || itemRes.status >= 300)
    return {
      ...base,
      error: scrubSecrets(
        `${deniedNote}改用读回 listing 核对也失败：${spApiErrorDetail(itemRes.body, itemRes.status)}`,
        cfg,
      ),
    };
  const fields = fieldsOf(row);
  const pt = await loadProductType(ctx);
  const expectedKw = splitGenericKeywords(fields.searchTerms, pt?.genericKeyword ?? null).values;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const landed =
    norm(listingsAttrValues(itemRes.body, "item_name")[0] ?? "") === norm(fields.title) &&
    listingsAttrValues(itemRes.body, "bullet_point").map(norm).join("\n") ===
      fields.bullets.map(norm).join("\n") &&
    norm(listingsAttrValues(itemRes.body, "product_description")[0] ?? "") ===
      norm(fields.description) &&
    listingsAttrValues(itemRes.body, "generic_keyword").map(norm).join(" ") ===
      expectedKw.map(norm).join(" ");
  if (landed) {
    await db
      .update(schema.listings)
      .set({ submissionStatus: "ACCEPTED", submissionIssues: "[]" })
      .where(eq(schema.listings.id, row.id));
    return {
      ...base,
      status: "ACCEPTED",
      issues: [],
      note: `${deniedNote}已改用读回亚马逊 listing 核对：标题、五点、描述、搜索词都已是 ERP 已保存的内容，确认这次提交已生效。`,
    };
  }
  return {
    ...base,
    note: `${deniedNote}已改用读回亚马逊 listing 核对：四个字段还不是 ERP 已保存的内容（可能还在处理中，也可能已被判无效）；下面显示的是提交当时亚马逊返回的状态和问题。`,
  };
}

// The "value" strings of one attribute in a getListingsItem response.
function listingsAttrValues(body: unknown, name: string): string[] {
  const b = body as { attributes?: Record<string, unknown> } | null;
  const arr = b?.attributes?.[name];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((e) => {
      const o = e as { value?: unknown } | null;
      return typeof o?.value === "string" ? o.value : null;
    })
    .filter((x): x is string => x != null);
}

// ---------------------------------------------------------------------------
// Bulk edit — one field, one operation, applied to many listings.
//
// The flow mirrors the single-listing draft discipline: a preview computes
// every row's before/after plus the issues that would block it, and apply
// either writes pending drafts (text fields) or publishes directly after
// snapshotting each listing into its version history ("批量修改前"), so a
// batch publish can be undone per listing from the detail page.
// ---------------------------------------------------------------------------

const bulkOpShape = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
  field: z.enum([
    "title",
    "highlights",
    "description",
    "bullets",
    "searchTerms",
    "price",
    "status",
  ]),
  operation: z.enum(["replace", "set", "prepend", "append"]),
  find: z.string().default(""),
  replace: z.string().default(""),
  value: z.string().default(""),
});
type BulkOp = z.infer<typeof bulkOpShape>;

function applyTextOp(cur: string, op: BulkOp): string {
  switch (op.operation) {
    case "replace":
      return op.find === "" ? cur : cur.split(op.find).join(op.replace);
    case "set":
      return op.value;
    case "prepend":
      return op.value + cur;
    case "append":
      return cur + op.value;
  }
}

function bulkCompute(
  row: ListingRow,
  op: BulkOp,
): {
  fields: Fields;
  price: number | null;
  status: string;
  before: string;
  after: string;
  extraIssues: string[];
} {
  const fields = fieldsOf(row);
  const extraIssues: string[] = [];
  let price = row.price;
  let status: string = row.status;
  let before = "";
  let after = "";
  if (op.field === "price") {
    before = row.price == null ? "" : String(row.price);
    const n = Number(op.value);
    if (op.operation !== "set" || !Number.isFinite(n) || n <= 0) {
      extraIssues.push("售价只能「统一设为」一个大于 0 的数字");
      after = before;
    } else {
      price = n;
      after = String(n);
    }
  } else if (op.field === "status") {
    before = row.status;
    if (op.operation !== "set" || (op.value !== "active" && op.value !== "inactive")) {
      extraIssues.push("在售状态只能「统一设为」在售或停售");
      after = before;
    } else {
      status = op.value;
      after = op.value;
    }
  } else if (op.field === "bullets") {
    before = fields.bullets.join("\n");
    after = applyTextOp(before, op);
    fields.bullets = after
      .split("\n")
      .map((b) => b.trim())
      .filter(Boolean);
  } else {
    before = fields[op.field];
    after = applyTextOp(before, op);
    fields[op.field] = after;
  }
  return { fields, price, status, before, after, extraIssues };
}

const IMAGE_ISSUE_PREFIXES = ["缺主图", "主图不是", "主图尺寸", "主图建议"];

// Issues that block a bulk row: problems the change itself introduces, plus
// the hard length limits on the edited field (title ≤75, highlights ≤125)
// even when they pre-date the edit. Pre-existing unrelated problems (e.g. a
// missing main image while editing the title) never block the row.
function bulkBlockingIssues(
  row: ListingRow,
  beforeFields: Fields,
  afterFields: Fields,
  images: Pick<ImageRow, "slot" | "kind" | "mimeType" | "width" | "height">[],
  field: BulkOp["field"],
  extraIssues: string[],
): string[] {
  const beforeIssues = validateListing(beforeFields, row.model, images);
  const afterIssues = validateListing(afterFields, row.model, images);
  const blocked = new Set<string>(extraIssues);
  for (const issue of afterIssues) {
    if (IMAGE_ISSUE_PREFIXES.some((p) => issue.startsWith(p))) continue;
    if (!beforeIssues.includes(issue)) blocked.add(issue);
  }
  if (field === "title" && afterFields.title.trim().length > 75)
    blocked.add(`标题 ${afterFields.title.trim().length} 字符，超过 75 上限`);
  if (field === "title" && !afterFields.title.trim()) blocked.add("标题为空");
  if (field === "highlights" && afterFields.highlights.length > 125)
    blocked.add(`亮点 ${afterFields.highlights.length} 字符，超过 125 上限`);
  if (field === "description" && !afterFields.description.trim())
    blocked.add("长描述为空");
  return [...blocked];
}

async function loadBulkRows(ctx: Ctx, ids: number[]) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.listings)
    .where(inArray(schema.listings.id, ids));
  const images = rows.length
    ? await db
        .select()
        .from(schema.listingImages)
        .where(inArray(schema.listingImages.listingId, rows.map((r) => r.id)))
    : [];
  return { rows, images };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const summaryShape = z.object({
  id: z.number(),
  asin: z.string(),
  sku: z.string(),
  model: z.string(),
  color: z.string(),
  status: z.string(),
  syncStatus: z.string(),
  title: z.string(),
  price: z.number().nullable(),
  currency: z.string(),
  mainImageUrl: z.string().nullable(),
  imageCount: z.number(),
  hasDraft: z.boolean(),
  issues: z.array(z.string()),
  updatedAt: z.string(),
  // Latest SP-API submission recorded on the listing (nulls when never
  // submitted).
  submissionId: z.string().nullable(),
  submissionStatus: z.string().nullable(),
  submissionIssues: z.array(submissionIssueShape),
  submittedAt: z.string().nullable(),
});

function submissionOf(row: ListingRow) {
  return {
    submissionId: row.submissionId,
    submissionStatus: row.submissionStatus,
    submissionIssues: parseStoredIssues(row.submissionIssues),
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
  };
}

export const Actions = {
  listListings: defineAction({
    description:
      "Lists all ASIN listings in the ERP with SKU/model/color, title, main image, draft flag, validation issues and sync status. Optional text query filters by ASIN, SKU, model, color or title.",
    request: z.object({
      query: z.string().default(""),
      syncStatus: z.string().default(""),
      limit: z.number().int().positive().max(500).default(300),
    }),
    response: z.object({
      listings: z.array(summaryShape),
      total: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.listings)
        .orderBy(desc(schema.listings.updatedAt))
        .limit(1000);
      const ids = rows.map((r) => r.id);
      const images = ids.length
        ? await db
            .select()
            .from(schema.listingImages)
            .where(inArray(schema.listingImages.listingId, ids))
        : [];
      const drafts = ids.length
        ? await db
            .select()
            .from(schema.listingDrafts)
            .where(inArray(schema.listingDrafts.listingId, ids))
        : [];
      const draftIds = new Set(drafts.map((d) => d.listingId));
      const q = args.query.trim().toLowerCase();
      const out = [];
      for (const row of rows) {
        if (
          args.syncStatus &&
          row.syncStatus !== args.syncStatus &&
          !(args.syncStatus === "draft" && draftIds.has(row.id))
        )
          continue;
        if (
          q &&
          !`${row.asin} ${row.sku} ${row.model} ${row.color} ${row.title}`
            .toLowerCase()
            .includes(q)
        )
          continue;
        const imgs = images.filter((i) => i.listingId === row.id);
        const main = imgs.find((i) => i.slot === "MAIN");
        const mainResolved = main ? await resolveImage(ctx, main) : null;
        out.push({
          id: row.id,
          asin: row.asin,
          sku: row.sku,
          model: row.model,
          color: row.color,
          status: row.status,
          syncStatus: row.syncStatus,
          title: row.title,
          price: row.price,
          currency: row.currency,
          mainImageUrl: mainResolved?.displayUrl ?? null,
          imageCount: imgs.length,
          hasDraft: draftIds.has(row.id),
          issues: validateListing(fieldsOf(row), row.model, imgs),
          updatedAt: row.updatedAt.toISOString(),
          ...submissionOf(row),
        });
        if (out.length >= args.limit) break;
      }
      return { listings: out, total: rows.length };
    },
  }),

  getListing: defineAction({
    description:
      "Returns one listing's complete info: all text fields, all image slots (MAIN + PT01–PT08) with URLs and dimensions, any pending draft, and version history metadata.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      listing: summaryShape,
      fields: fieldsShape,
      images: z.array(imageOut),
      draft: z
        .object({
          id: z.number(),
          source: z.string(),
          fields: fieldsShape,
          imageNotes: z.array(z.object({ slot: z.string(), note: z.string() })),
          rationale: z.string(),
          createdAt: z.string(),
        })
        .nullable(),
      versions: z.array(
        z.object({ id: z.number(), note: z.string(), createdAt: z.string() }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.listings)
        .where(eq(schema.listings.id, args.id));
      if (!row) throw new Error(`getListing: no listing with id ${args.id}`);
      const imgs = await db
        .select()
        .from(schema.listingImages)
        .where(eq(schema.listingImages.listingId, args.id));
      const ordered = IMAGE_SLOTS.map((s) => imgs.find((i) => i.slot === s)).filter(
        (i): i is ImageRow => i != null,
      );
      const images = await Promise.all(ordered.map((i) => resolveImage(ctx, i)));
      const [draft] = await db
        .select()
        .from(schema.listingDrafts)
        .where(eq(schema.listingDrafts.listingId, args.id))
        .orderBy(desc(schema.listingDrafts.id))
        .limit(1);
      const versions = await db
        .select()
        .from(schema.listingVersions)
        .where(eq(schema.listingVersions.listingId, args.id))
        .orderBy(desc(schema.listingVersions.id))
        .limit(50);
      const main = ordered.find((i) => i.slot === "MAIN");
      const mainResolved = main ? await resolveImage(ctx, main) : null;
      let draftOut = null;
      if (draft) {
        let f: Fields = fieldsOf(row);
        let notes: { slot: string; note: string }[] = [];
        try {
          f = fieldsShape.parse(JSON.parse(draft.fields));
        } catch { /* keep current fields */ }
        try {
          const n: unknown = JSON.parse(draft.imageNotes);
          if (Array.isArray(n))
            notes = n.filter(
              (x): x is { slot: string; note: string } =>
                typeof x === "object" && x != null &&
                typeof (x as { slot?: unknown }).slot === "string" &&
                typeof (x as { note?: unknown }).note === "string",
            );
        } catch { /* no notes */ }
        draftOut = {
          id: draft.id,
          source: draft.source,
          fields: f,
          imageNotes: notes,
          rationale: draft.rationale,
          createdAt: draft.createdAt.toISOString(),
        };
      }
      return {
        listing: {
          id: row.id,
          asin: row.asin,
          sku: row.sku,
          model: row.model,
          color: row.color,
          status: row.status,
          syncStatus: row.syncStatus,
          title: row.title,
          price: row.price,
          currency: row.currency,
          mainImageUrl: mainResolved?.displayUrl ?? null,
          imageCount: ordered.length,
          hasDraft: draft != null,
          issues: validateListing(fieldsOf(row), row.model, ordered),
          updatedAt: row.updatedAt.toISOString(),
          ...submissionOf(row),
        },
        fields: fieldsOf(row),
        images,
        draft: draftOut,
        versions: versions.map((v) => ({
          id: v.id,
          note: v.note,
          createdAt: v.createdAt.toISOString(),
        })),
      };
    },
  }),

  createListing: defineAction({
    description:
      "Creates a listing for an ASIN (or returns the existing one's id). Accepts identity fields and any known text fields and image URLs.",
    request: z.object({
      asin: z.string().min(6).max(20),
      sku: z.string().default(""),
      model: z.string().default(""),
      color: z.string().default(""),
      title: z.string().default(""),
      highlights: z.string().default(""),
      description: z.string().default(""),
      bullets: z.array(z.string()).max(10).default([]),
      searchTerms: z.string().default(""),
      price: z.number().positive().nullable().default(null),
      images: z
        .array(z.object({ slot: z.string(), url: z.string().url() }))
        .max(9)
        .default([]),
    }),
    response: z.object({ id: z.number(), created: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const asin = args.asin.trim().toUpperCase();
      const [existing] = await db
        .select()
        .from(schema.listings)
        .where(eq(schema.listings.asin, asin));
      if (existing) return { id: existing.id, created: false };
      const [row] = await db
        .insert(schema.listings)
        .values({
          asin,
          sku: args.sku,
          model: args.model,
          color: args.color,
          title: args.title,
          highlights: args.highlights,
          description: args.description,
          bullets: JSON.stringify(args.bullets),
          searchTerms: args.searchTerms,
          price: args.price,
        })
        .returning({ id: schema.listings.id });
      if (!row) throw new Error("createListing: insert returned no rows");
      for (const img of args.images) {
        if (!(IMAGE_SLOTS as readonly string[]).includes(img.slot)) continue;
        await db.insert(schema.listingImages).values({
          listingId: row.id,
          slot: img.slot,
          kind: "url",
          url: img.url,
        });
      }
      ctx.invalidateQueries();
      return { id: row.id, created: true };
    },
  }),

  updateListingMeta: defineAction({
    description:
      "Updates a listing's identity fields (seller SKU, model number, color, active status, price).",
    request: z.object({
      id: z.number().int().positive(),
      sku: z.string(),
      model: z.string(),
      color: z.string(),
      status: z.enum(["active", "inactive"]),
      price: z.number().positive().nullable(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<Ok> {
      await touchListing(ctx, args.id, {
        sku: args.sku,
        model: args.model,
        color: args.color,
        status: args.status,
        price: args.price,
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveFields: defineAction({
    description:
      "Saves edited listing text fields (title, highlights, description, bullets, search terms) as the listing's current content and returns validation issues.",
    request: z.object({ id: z.number().int().positive(), fields: fieldsShape }),
    response: z.object({ ok: z.literal(true), issues: z.array(z.string()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await touchListing(ctx, args.id, {
        title: args.fields.title,
        highlights: args.fields.highlights,
        description: args.fields.description,
        bullets: JSON.stringify(args.fields.bullets),
        searchTerms: args.fields.searchTerms,
      });
      const [row] = await db
        .select()
        .from(schema.listings)
        .where(eq(schema.listings.id, args.id));
      const imgs = await db
        .select()
        .from(schema.listingImages)
        .where(eq(schema.listingImages.listingId, args.id));
      ctx.invalidateQueries();
      return {
        ok: true as const,
        issues: row ? validateListing(fieldsOf(row), row.model, imgs) : [],
      };
    },
  }),

  deleteListing: defineAction({
    description: "Deletes a listing and its images, drafts and versions from the ERP.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db<typeof schema>();
      const imgs = await db
        .select()
        .from(schema.listingImages)
        .where(eq(schema.listingImages.listingId, args.id));
      for (const img of imgs) {
        if (img.blobKey) await ctx.blobs.delete(img.blobKey).catch(() => {});
      }
      await db
        .delete(schema.listingImages)
        .where(eq(schema.listingImages.listingId, args.id));
      await db
        .delete(schema.listingDrafts)
        .where(eq(schema.listingDrafts.listingId, args.id));
      await db
        .delete(schema.listingVersions)
        .where(eq(schema.listingVersions.listingId, args.id));
      await db.delete(schema.listings).where(eq(schema.listings.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  aiOptimize: defineAction({
    description:
      "AI interface: reads one listing's full current info (all text fields plus every image slot's metadata) and writes an optimized DRAFT following the user's Haul rules (title keeps model number and ≤75 chars, highlights ≤125 with no core-word overlap with the title, no promo/subjective words). The draft never overwrites saved content until publishDraft is called. Content-vs-image mismatches it cannot verify are flagged for human image checking. Returns a summary (asin/sku/new title/rationale) so batch callers can report per-item results.",
    request: z.object({ id: z.number().int().positive() }),
    response: aiOptimizeResponse,
    async handler(ctx, args): Promise<AiOptimizeResult> {
      const res = await runAiOptimize(ctx, args.id);
      ctx.invalidateQueries();
      return res;
    },
  }),

  saveDraft: defineAction({
    description:
      "Saves a manually edited draft for a listing without touching its saved content; the draft replaces any previous pending draft.",
    request: z.object({ id: z.number().int().positive(), fields: fieldsShape }),
    response: z.object({ draftId: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.listingDrafts)
        .where(eq(schema.listingDrafts.listingId, args.id));
      const [draft] = await db
        .insert(schema.listingDrafts)
        .values({
          listingId: args.id,
          source: "manual",
          fields: JSON.stringify(args.fields),
          imageNotes: "[]",
          rationale: "",
        })
        .returning({ id: schema.listingDrafts.id });
      if (!draft) throw new Error("saveDraft: insert returned no rows");
      await touchListing(ctx, args.id, { syncStatus: "draft" });
      ctx.invalidateQueries();
      return { draftId: draft.id };
    },
  }),

  discardDraft: defineAction({
    description: "Discards a listing's pending draft; saved content is unchanged.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.listingDrafts)
        .where(eq(schema.listingDrafts.listingId, args.id));
      const [row] = await db
        .select()
        .from(schema.listings)
        .where(eq(schema.listings.id, args.id));
      if (row && row.syncStatus === "draft")
        await touchListing(ctx, args.id, { syncStatus: "local" });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  publishDraft: defineAction({
    description:
      "Publishes a listing's pending draft into its saved content. The pre-publish state is snapshotted into version history first, so it can be restored.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true), issues: z.array(z.string()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [draft] = await db
        .select()
        .from(schema.listingDrafts)
        .where(eq(schema.listingDrafts.listingId, args.id))
        .orderBy(desc(schema.listingDrafts.id))
        .limit(1);
      if (!draft) throw new Error("publishDraft: no pending draft");
      const fields = fieldsShape.parse(JSON.parse(draft.fields));
      await snapshotOf(ctx, args.id, draft.source === "ai" ? "发布 AI 草稿前" : "发布手动草稿前");
      await touchListing(ctx, args.id, {
        title: fields.title,
        highlights: fields.highlights,
        description: fields.description,
        bullets: JSON.stringify(fields.bullets),
        searchTerms: fields.searchTerms,
        syncStatus: "draft",
      });
      await db.delete(schema.listingDrafts).where(eq(schema.listingDrafts.id, draft.id));
      const [row] = await db
        .select()
        .from(schema.listings)
        .where(eq(schema.listings.id, args.id));
      const imgs = await db
        .select()
        .from(schema.listingImages)
        .where(eq(schema.listingImages.listingId, args.id));
      ctx.invalidateQueries();
      return {
        ok: true as const,
        issues: row ? validateListing(fieldsOf(row), row.model, imgs) : [],
      };
    },
  }),

  confirmReady: defineAction({
    description:
      "Marks a listing's current saved content as user-confirmed (ready). Snapshots the confirmed state into version history. Once SP-API authorization exists this is the state that gets submitted to Amazon.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<Ok> {
      await snapshotOf(ctx, args.id, "确认发布");
      await touchListing(ctx, args.id, { syncStatus: "ready" });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  restoreVersion: defineAction({
    description:
      "Restores a listing's fields, meta and image slots from a version snapshot. The current state is auto-snapshotted first so the restore itself can be undone.",
    request: z.object({
      id: z.number().int().positive(),
      versionId: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db<typeof schema>();
      const [version] = await db
        .select()
        .from(schema.listingVersions)
        .where(
          and(
            eq(schema.listingVersions.id, args.versionId),
            eq(schema.listingVersions.listingId, args.id),
          ),
        );
      if (!version) throw new Error("restoreVersion: version not found");
      const snap = JSON.parse(version.snapshot) as {
        fields: Fields;
        meta: { sku: string; model: string; color: string; status: string; price: number | null; currency: string };
        images: {
          slot: string; kind: string; url: string | null; blobKey: string | null;
          mimeType: string | null; width: number | null; height: number | null; aiNote: string | null;
        }[];
      };
      await snapshotOf(ctx, args.id, "恢复旧版本前自动备份");
      await touchListing(ctx, args.id, {
        title: snap.fields.title,
        highlights: snap.fields.highlights,
        description: snap.fields.description,
        bullets: JSON.stringify(snap.fields.bullets),
        searchTerms: snap.fields.searchTerms,
        sku: snap.meta.sku,
        model: snap.meta.model,
        color: snap.meta.color,
        price: snap.meta.price,
        syncStatus: "draft",
      });
      await db
        .delete(schema.listingImages)
        .where(eq(schema.listingImages.listingId, args.id));
      for (const img of snap.images) {
        if (!(IMAGE_SLOTS as readonly string[]).includes(img.slot)) continue;
        // Uploaded blobs deleted since the snapshot cannot be resurrected.
        if (img.kind === "upload" && img.blobKey) {
          const head = await ctx.blobs.head(img.blobKey).catch(() => null);
          if (!head) continue;
        }
        await db.insert(schema.listingImages).values({
          listingId: args.id,
          slot: img.slot,
          kind: img.kind === "upload" ? "upload" : "url",
          url: img.url,
          blobKey: img.blobKey,
          mimeType: img.mimeType,
          width: img.width,
          height: img.height,
          aiNote: img.aiNote,
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  importListings: defineAction({
    description:
      "Bulk-imports listings (e.g. the user's Haul SKUs) as JSON items with ASIN, SKU, model, color, text fields and image URLs. Upserts by ASIN; existing listings keep their uploaded images and drafts.",
    request: z.object({
      items: z
        .array(
          z.object({
            asin: z.string().min(6).max(20),
            sku: z.string().default(""),
            model: z.string().default(""),
            color: z.string().default(""),
            title: z.string().default(""),
            highlights: z.string().default(""),
            description: z.string().default(""),
            bullets: z.array(z.string()).max(10).default([]),
            searchTerms: z.string().default(""),
            price: z.number().positive().nullable().default(null),
            images: z
              .array(z.object({ slot: z.string(), url: z.string().url() }))
              .max(9)
              .default([]),
          }),
        )
        .min(1)
        .max(500),
    }),
    response: z.object({
      created: z.number(),
      updated: z.number(),
      errors: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let created = 0;
      let updated = 0;
      const errors: string[] = [];
      for (const item of args.items) {
        const asin = item.asin.trim().toUpperCase();
        try {
          const [existing] = await db
            .select()
            .from(schema.listings)
            .where(eq(schema.listings.asin, asin));
          let listingId: number;
          if (existing) {
            listingId = existing.id;
            await touchListing(ctx, listingId, {
              sku: item.sku || existing.sku,
              model: item.model || existing.model,
              color: item.color || existing.color,
              title: item.title || existing.title,
              highlights: item.highlights || existing.highlights,
              description: item.description || existing.description,
              bullets: item.bullets.length
                ? JSON.stringify(item.bullets)
                : existing.bullets,
              searchTerms: item.searchTerms || existing.searchTerms,
              price: item.price ?? existing.price,
            });
            updated++;
          } else {
            const [row] = await db
              .insert(schema.listings)
              .values({
                asin,
                sku: item.sku,
                model: item.model,
                color: item.color,
                title: item.title,
                highlights: item.highlights,
                description: item.description,
                bullets: JSON.stringify(item.bullets),
                searchTerms: item.searchTerms,
                price: item.price,
              })
              .returning({ id: schema.listings.id });
            if (!row) throw new Error("insert returned no rows");
            listingId = row.id;
            created++;
          }
          for (const img of item.images) {
            if (!(IMAGE_SLOTS as readonly string[]).includes(img.slot)) continue;
            const [old] = await db
              .select()
              .from(schema.listingImages)
              .where(
                and(
                  eq(schema.listingImages.listingId, listingId),
                  eq(schema.listingImages.slot, img.slot),
                ),
              );
            // Never overwrite a user's uploaded white-background image on import.
            if (old?.kind === "upload") continue;
            if (old) await db.delete(schema.listingImages).where(eq(schema.listingImages.id, old.id));
            await db.insert(schema.listingImages).values({
              listingId,
              slot: img.slot,
              kind: "url",
              url: img.url,
            });
          }
        } catch (e) {
          errors.push(`${asin}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      ctx.invalidateQueries();
      return { created, updated, errors };
    },
  }),

  exportListings: defineAction({
    description:
      "Exports every listing's complete data (identity, all text fields, all image slots with source URLs) as JSON items — the full read surface for the assistant or for spreadsheet work.",
    request: z.object({}),
    response: z.object({
      items: z.array(
        z.object({
          asin: z.string(),
          sku: z.string(),
          model: z.string(),
          color: z.string(),
          status: z.string(),
          syncStatus: z.string(),
          price: z.number().nullable(),
          currency: z.string(),
          fields: fieldsShape,
          images: z.array(
            z.object({
              slot: z.string(),
              kind: z.string(),
              url: z.string().nullable(),
              width: z.number().nullable(),
              height: z.number().nullable(),
            }),
          ),
          hasDraft: z.boolean(),
          updatedAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.listings)
        .orderBy(desc(schema.listings.updatedAt));
      const ids = rows.map((r) => r.id);
      const images = ids.length
        ? await db
            .select()
            .from(schema.listingImages)
            .where(inArray(schema.listingImages.listingId, ids))
        : [];
      const drafts = ids.length
        ? await db
            .select()
            .from(schema.listingDrafts)
            .where(inArray(schema.listingDrafts.listingId, ids))
        : [];
      const draftIds = new Set(drafts.map((d) => d.listingId));
      return {
        items: rows.map((row) => ({
          asin: row.asin,
          sku: row.sku,
          model: row.model,
          color: row.color,
          status: row.status,
          syncStatus: row.syncStatus,
          price: row.price,
          currency: row.currency,
          fields: fieldsOf(row),
          images: images
            .filter((i) => i.listingId === row.id)
            .map((i) => ({
              slot: i.slot,
              kind: i.kind,
              url: i.kind === "url" ? i.url : null,
              width: i.width,
              height: i.height,
            })),
          hasDraft: draftIds.has(row.id),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    },
  }),

  bulkPreview: defineAction({
    description:
      "Previews a bulk edit (one field + one operation: find/replace, set, prepend or append) across many listings without writing anything: returns each row's before/after text, whether it changed, and the validation issues that would block applying it (e.g. title over 75 chars, highlights over 125).",
    request: bulkOpShape,
    response: z.object({
      rows: z.array(
        z.object({
          id: z.number(),
          asin: z.string(),
          sku: z.string(),
          before: z.string(),
          after: z.string(),
          changed: z.boolean(),
          issues: z.array(z.string()),
        }),
      ),
      changedCount: z.number(),
      blockedCount: z.number(),
    }),
    async handler(ctx, args) {
      const { rows, images } = await loadBulkRows(ctx, args.ids);
      const byId = new Map(rows.map((r) => [r.id, r]));
      const out = [];
      for (const id of args.ids) {
        const row = byId.get(id);
        if (!row) continue;
        const imgs = images.filter((i) => i.listingId === row.id);
        const computed = bulkCompute(row, args);
        const issues = bulkBlockingIssues(
          row,
          fieldsOf(row),
          computed.fields,
          imgs,
          args.field,
          computed.extraIssues,
        );
        out.push({
          id: row.id,
          asin: row.asin,
          sku: row.sku,
          before: computed.before,
          after: computed.after,
          changed: computed.before !== computed.after,
          issues,
        });
      }
      return {
        rows: out,
        changedCount: out.filter((r) => r.changed && r.issues.length === 0).length,
        blockedCount: out.filter((r) => r.issues.length > 0).length,
      };
    },
  }),

  bulkApply: defineAction({
    description:
      "Applies a bulk edit previewed by bulkPreview. mode=draft writes each changed row as a pending draft (text fields only; drafts still need per-listing publish). mode=publish writes the changes directly, snapshotting every listing into version history first (note 批量修改前) so each can be restored. Rows with blocking validation issues or no change are skipped and reported per row.",
    request: bulkOpShape.extend({
      mode: z.enum(["draft", "publish"]),
    }),
    response: z.object({
      applied: z.number(),
      skipped: z.array(
        z.object({ id: z.number(), asin: z.string(), reason: z.string() }),
      ),
      failed: z.array(
        z.object({ id: z.number(), asin: z.string(), reasons: z.array(z.string()) }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { rows, images } = await loadBulkRows(ctx, args.ids);
      const byId = new Map(rows.map((r) => [r.id, r]));
      let applied = 0;
      const skipped: { id: number; asin: string; reason: string }[] = [];
      const failed: { id: number; asin: string; reasons: string[] }[] = [];
      for (const id of args.ids) {
        const row = byId.get(id);
        if (!row) {
          failed.push({ id, asin: "", reasons: ["商品不存在"] });
          continue;
        }
        const imgs = images.filter((i) => i.listingId === row.id);
        const computed = bulkCompute(row, args);
        if (computed.before === computed.after) {
          skipped.push({ id, asin: row.asin, reason: "无变化" });
          continue;
        }
        const issues = bulkBlockingIssues(
          row,
          fieldsOf(row),
          computed.fields,
          imgs,
          args.field,
          computed.extraIssues,
        );
        if (issues.length > 0) {
          failed.push({ id, asin: row.asin, reasons: issues });
          continue;
        }
        if (args.mode === "draft") {
          if (args.field === "price" || args.field === "status") {
            failed.push({
              id,
              asin: row.asin,
              reasons: ["售价 / 在售状态不能存草稿，请用直接发布"],
            });
            continue;
          }
          await db
            .delete(schema.listingDrafts)
            .where(eq(schema.listingDrafts.listingId, id));
          await db.insert(schema.listingDrafts).values({
            listingId: id,
            source: "manual",
            fields: JSON.stringify(computed.fields),
            imageNotes: "[]",
            rationale: "批量修改草稿",
          });
          await touchListing(ctx, id, { syncStatus: "draft" });
        } else {
          await snapshotOf(ctx, id, "批量修改前");
          await touchListing(ctx, id, {
            title: computed.fields.title,
            highlights: computed.fields.highlights,
            description: computed.fields.description,
            bullets: JSON.stringify(computed.fields.bullets),
            searchTerms: computed.fields.searchTerms,
            price: computed.price,
            status: computed.status === "inactive" ? "inactive" : "active",
          });
        }
        applied++;
      }
      ctx.invalidateQueries();
      return { applied, skipped, failed };
    },
  }),

  refreshListing: defineAction({
    description:
      "Refreshes ONE listing from Amazon's live Catalog (read-only against Amazon): pulls the ASIN's current item name, product description, bullet points, search terms and full image set (MAIN + PT01–PT08, largest size per slot) via SP-API and overwrites the ERP's saved fields/images with them. The pre-refresh state is snapshotted into version history first, and the result lists exactly which fields changed. Fields Amazon returns empty for (and Product Highlights, which Catalog does not expose) are left untouched.",
    request: z.object({ id: z.number().int().positive() }),
    response: refreshResultShape,
    async handler(ctx, args) {
      const cfg = await loadSpApiConfig(ctx);
      const result = await refreshOneListing(ctx, args.id, cfg);
      if (result.ok && result.changedFields.length > 0) ctx.invalidateQueries();
      return result;
    },
  }),

  refreshListings: defineAction({
    description:
      "Batch version of refreshListing: refreshes many listings from Amazon's live Catalog one by one (throttled to respect Catalog rate limits), each snapshotting its pre-refresh state first. Returns per-ASIN results with success/failure, which fields changed, and failure reasons. Read-only against Amazon.",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(500),
    }),
    response: z.object({
      total: z.number(),
      succeeded: z.number(),
      failed: z.number(),
      changed: z.number(),
      results: z.array(refreshResultShape),
    }),
    async handler(ctx, args) {
      const cfg = await loadSpApiConfig(ctx);
      const results: RefreshResult[] = [];
      for (let i = 0; i < args.ids.length; i++) {
        const id = args.ids[i];
        if (id == null) continue;
        if (i > 0) await new Promise((r) => setTimeout(r, 350));
        try {
          results.push(await refreshOneListing(ctx, id, cfg));
        } catch (e) {
          results.push({
            ok: false,
            error: scrubSecrets(e instanceof Error ? e.message : String(e), cfg),
            asin: "",
            changedFields: [],
            changes: [],
            imageCountBefore: 0,
            imageCountAfter: 0,
            refreshedAt: new Date().toISOString(),
          });
        }
      }
      if (results.some((r) => r.ok && r.changedFields.length > 0)) ctx.invalidateQueries();
      return {
        total: results.length,
        succeeded: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
        changed: results.filter((r) => r.ok && r.changedFields.length > 0).length,
        results,
      };
    },
  }),

  getSettings: defineAction({
    description:
      "Returns the ERP's Amazon connection settings and SP-API connection state: marketplace, seller id, whether each credential (LWA client id / client secret / refresh token) is set — never the credential values — the verified-connected flag (set only after testConnection passes), the last connection-test result, and the resolved bag product type for Listings submission (null until resolveProductType has run).",
    request: z.object({}),
    response: z.object({
      marketplace: z.string(),
      sellerId: z.string(),
      spApiConnected: z.boolean(),
      clientIdSet: z.boolean(),
      clientSecretSet: z.boolean(),
      refreshTokenSet: z.boolean(),
      lastTest: z
        .object({ ok: z.boolean(), at: z.string(), detail: z.string() })
        .nullable(),
      productType: z
        .object({
          name: z.string(),
          displayName: z.string(),
          resolvedAt: z.string(),
          genericKeywordMaxItems: z.number().nullable(),
          genericKeywordMaxLength: z.number().nullable(),
          requiredAttributes: z.array(z.string()),
          missingRequired: z.array(z.string()),
        })
        .nullable(),
    }),
    async handler(ctx) {
      const cfg = await loadSpApiConfig(ctx);
      const pt = await loadProductType(ctx);
      return {
        marketplace: cfg.marketplace,
        sellerId: cfg.sellerId,
        spApiConnected: cfg.connected,
        clientIdSet: cfg.clientId !== "",
        clientSecretSet: cfg.clientSecret !== "",
        refreshTokenSet: cfg.refreshToken !== "",
        lastTest: cfg.lastTest,
        productType: pt
          ? {
              name: pt.name,
              displayName: pt.displayName,
              resolvedAt: pt.resolvedAt,
              genericKeywordMaxItems: pt.genericKeyword?.maxItems ?? null,
              genericKeywordMaxLength: pt.genericKeyword?.maxLength ?? null,
              requiredAttributes: pt.requiredAttributes,
              missingRequired: pt.missingRequired,
            }
          : null,
      };
    },
  }),

  saveSettings: defineAction({
    description:
      "Saves connection settings: marketplace, seller id, and the SP-API credentials the user pastes into the Settings UI (LWA client id, client secret, refresh token). A blank credential field leaves the stored value unchanged. Credential values are stored server-side only and never returned by any action. Changing any credential clears the verified-connected flag until testConnection passes again.",
    request: z.object({
      marketplace: z.string().max(10),
      sellerId: z.string().max(64),
      clientId: z.string().max(512).default(""),
      clientSecret: z.string().max(512).default(""),
      refreshToken: z.string().max(4096).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<Ok> {
      const cfg = await loadSpApiConfig(ctx);
      await setSetting(ctx, "marketplace", args.marketplace.trim());
      await setSetting(ctx, "seller_id", args.sellerId.trim());
      let credsChanged = false;
      const creds: [string, string, string][] = [
        [SPAPI_KEY.clientId, args.clientId, cfg.clientId],
        [SPAPI_KEY.clientSecret, args.clientSecret, cfg.clientSecret],
        [SPAPI_KEY.refreshToken, args.refreshToken, cfg.refreshToken],
      ];
      for (const [key, provided, stored] of creds) {
        const v = provided.trim();
        if (v !== "" && v !== stored) {
          await setSetting(ctx, key, v);
          credsChanged = true;
        }
      }
      if (credsChanged) {
        await setSetting(ctx, SPAPI_KEY.connected, "0");
        await setSetting(ctx, SPAPI_KEY.lastTest, "");
        // The cached access token was minted from the old credentials.
        await setSetting(ctx, SPAPI_KEY.accessToken, "");
        await setSetting(ctx, SPAPI_KEY.accessTokenExp, "0");
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  testConnection: defineAction({
    description:
      "Verifies the stored SP-API credentials end to end: exchanges the refresh token for an access token at Amazon's LWA token endpoint, then calls getMarketplaceParticipations on the NA endpoint and reports which marketplaces the seller participates in. On success the connection is marked verified. The result never contains any credential value; failures return a sanitized stage and message.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      stage: z.string(),
      detail: z.string(),
      httpStatus: z.number().nullable(),
      sellerId: z.string(),
      marketplaces: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          countryCode: z.string(),
          isParticipating: z.boolean(),
          hasSuspendedListings: z.boolean(),
        }),
      ),
      testedAt: z.string(),
    }),
    async handler(ctx) {
      const cfg = await loadSpApiConfig(ctx);
      const testedAt = new Date().toISOString();
      type Mkt = {
        id: string;
        name: string;
        countryCode: string;
        isParticipating: boolean;
        hasSuspendedListings: boolean;
      };
      const finish = async (
        ok: boolean,
        stage: string,
        detail: string,
        httpStatus: number | null,
        marketplaces: Mkt[] = [],
      ) => {
        await setSetting(ctx, SPAPI_KEY.connected, ok ? "1" : "0");
        await setSetting(
          ctx,
          SPAPI_KEY.lastTest,
          JSON.stringify({ ok, at: testedAt, detail }),
        );
        ctx.invalidateQueries();
        return { ok, stage, detail, httpStatus, sellerId: cfg.sellerId, marketplaces, testedAt };
      };
      const missing: string[] = [];
      if (!cfg.clientId) missing.push("LWA Client ID");
      if (!cfg.clientSecret) missing.push("Client Secret");
      if (!cfg.refreshToken) missing.push("Refresh Token");
      if (!cfg.sellerId) missing.push("卖家 ID");
      if (missing.length)
        return finish(
          false,
          "credentials",
          `凭据未填完整，缺少：${missing.join("、")}。先在上方填好并保存，再测试。`,
          null,
        );
      const tok = await exchangeAccessToken(ctx, cfg);
      if ("error" in tok) return finish(false, "token", tok.error, tok.httpStatus);
      let res: { status: number; body: unknown };
      try {
        res = await fetchJsonRetry(`${NA_ENDPOINT}/sellers/v1/marketplaceParticipations`, {
          headers: { "x-amz-access-token": tok.accessToken },
        });
      } catch (e) {
        return finish(
          false,
          "participations",
          scrubSecrets(
            `连接 SP-API 失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
            cfg,
          ),
          null,
        );
      }
      if (res.status < 200 || res.status >= 300)
        return finish(
          false,
          "participations",
          scrubSecrets(`站点参与查询失败：${spApiErrorDetail(res.body, res.status)}`, cfg),
          res.status,
        );
      const payload = (res.body as { payload?: unknown } | null)?.payload;
      const marketplaces: Mkt[] = (Array.isArray(payload) ? payload : []).map((p) => {
        const o = p as {
          marketplace?: { id?: unknown; name?: unknown; countryCode?: unknown };
          participation?: { isParticipating?: unknown; hasSuspendedListings?: unknown };
        };
        return {
          id: typeof o.marketplace?.id === "string" ? o.marketplace.id : "",
          name: typeof o.marketplace?.name === "string" ? o.marketplace.name : "",
          countryCode:
            typeof o.marketplace?.countryCode === "string" ? o.marketplace.countryCode : "",
          isParticipating: o.participation?.isParticipating === true,
          hasSuspendedListings: o.participation?.hasSuspendedListings === true,
        };
      });
      const active = marketplaces.filter((m) => m.isParticipating).length;
      return finish(
        true,
        "done",
        `连接成功：卖家 ${cfg.sellerId}，令牌交换与站点查询都通过，共参与 ${active} 个站点。`,
        res.status,
        marketplaces,
      );
    },
  }),

  getCatalogItemTest: defineAction({
    description:
      "Read-only SP-API Catalog test: fetches one ASIN's catalog item (attributes, summaries, images, relationships) from the US marketplace using the stored credentials and returns it for the user to eyeball — including the variation-parent relationship (type VARIATION with the parent ASIN) when the ASIN is a variation child. It never writes anything — no listing rows are created or updated from it.",
    request: z.object({ asin: z.string().min(6).max(20) }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      asin: z.string(),
      summaries: z.array(z.record(z.string(), z.unknown())).nullable(),
      attributes: z.record(z.string(), z.unknown()).nullable(),
      images: z
        .array(
          z.object({
            variant: z.string(),
            link: z.string(),
            width: z.number().nullable(),
            height: z.number().nullable(),
          }),
        )
        .nullable(),
      // Catalog relationships for this ASIN, flattened across marketplaces:
      // each entry carries its relationship type (e.g. "VARIATION") and the
      // related ASINs split into parents and children.
      relationships: z
        .array(
          z.object({
            type: z.string(),
            parentAsins: z.array(z.string()),
            childAsins: z.array(z.string()),
          }),
        )
        .nullable(),
    }),
    async handler(ctx, args) {
      const asin = args.asin.trim().toUpperCase();
      const fail = (error: string) => ({
        ok: false,
        error,
        asin,
        summaries: null,
        attributes: null,
        images: null,
        relationships: null,
      });
      const cfg = await loadSpApiConfig(ctx);
      if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken)
        return fail("凭据未填完整：先在「亚马逊连接」设置里填入 Client ID、Client Secret 和 Refresh Token 并保存。");
      const tok = await exchangeAccessToken(ctx, cfg);
      if ("error" in tok) return fail(tok.error);
      const url = `${NA_ENDPOINT}/catalog/2022-04-01/items/${encodeURIComponent(asin)}?marketplaceIds=${US_MARKETPLACE_ID}&includedData=attributes,summaries,images,relationships`;
      let res: { status: number; body: unknown };
      try {
        res = await fetchJsonRetry(url, { headers: { "x-amz-access-token": tok.accessToken } });
      } catch (e) {
        return fail(
          scrubSecrets(
            `连接 SP-API 失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
            cfg,
          ),
        );
      }
      if (res.status < 200 || res.status >= 300)
        return fail(scrubSecrets(`目录查询失败：${spApiErrorDetail(res.body, res.status)}`, cfg));
      const body = res.body as {
        attributes?: unknown;
        summaries?: unknown;
        images?: unknown;
        relationships?: unknown;
      } | null;
      const summaries = Array.isArray(body?.summaries)
        ? (body.summaries as Record<string, unknown>[])
        : null;
      const attributes =
        body?.attributes != null &&
        typeof body.attributes === "object" &&
        !Array.isArray(body.attributes)
          ? (body.attributes as Record<string, unknown>)
          : null;
      const images: { variant: string; link: string; width: number | null; height: number | null }[] = [];
      if (Array.isArray(body?.images)) {
        for (const group of body.images as { images?: unknown }[]) {
          if (!Array.isArray(group?.images)) continue;
          for (const im of group.images as {
            variant?: unknown;
            link?: unknown;
            width?: unknown;
            height?: unknown;
          }[]) {
            if (typeof im?.link !== "string") continue;
            images.push({
              variant: typeof im.variant === "string" ? im.variant : "",
              link: im.link,
              width: typeof im.width === "number" ? im.width : null,
              height: typeof im.height === "number" ? im.height : null,
            });
          }
        }
      }
      // Relationships come back grouped by marketplace:
      // [{ marketplaceId, relationships: [{ type, parentAsins, childAsins, … }] }].
      // Flatten them so callers get each entry's type and its parent/child ASINs.
      const relationships: { type: string; parentAsins: string[]; childAsins: string[] }[] = [];
      if (Array.isArray(body?.relationships)) {
        const asAsins = (v: unknown): string[] =>
          Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
        for (const group of body.relationships as { relationships?: unknown }[]) {
          if (!Array.isArray(group?.relationships)) continue;
          for (const rel of group.relationships as {
            type?: unknown;
            parentAsins?: unknown;
            childAsins?: unknown;
          }[]) {
            relationships.push({
              type: typeof rel?.type === "string" ? rel.type : "",
              parentAsins: asAsins(rel?.parentAsins),
              childAsins: asAsins(rel?.childAsins),
            });
          }
        }
      }
      return {
        ok: true,
        error: null,
        asin,
        summaries,
        attributes,
        images,
        relationships: relationships.length ? relationships : null,
      };
    },
  }),

  resolveProductType: defineAction({
    description:
      "Determines the correct SP-API product type for a bag on the US marketplace via the Product Type Definitions API — never guessed: it searches definitions for handbag/bag keywords, uses HANDBAG when Amazon returns it (or the single unambiguous match), then fetches that type's definition and stores its attribute constraints (generic_keyword max items/length, required attributes) for the submission builder. Read-only against Amazon; submits nothing. Pass productType to force a specific type name from the returned candidates.",
    request: z.object({
      productType: z.string().max(64).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      productType: z.string().nullable(),
      displayName: z.string().nullable(),
      candidates: z.array(z.object({ name: z.string(), displayName: z.string() })),
      genericKeywordMaxItems: z.number().nullable(),
      genericKeywordMaxLength: z.number().nullable(),
      requiredAttributes: z.array(z.string()),
      missingRequired: z.array(z.string()),
      schemaNote: z.string(),
      resolvedAt: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const cfg = await loadSpApiConfig(ctx);
      const fail = (error: string, candidates: { name: string; displayName: string }[] = []) => ({
        ok: false,
        error,
        productType: null,
        displayName: null,
        candidates,
        genericKeywordMaxItems: null,
        genericKeywordMaxLength: null,
        requiredAttributes: [] as string[],
        missingRequired: [] as string[],
        schemaNote: "",
        resolvedAt: null,
      });
      if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken)
        return fail(
          "凭据未填完整：先在「亚马逊连接」设置里填入 Client ID、Client Secret 和 Refresh Token 并保存。",
        );
      const tok = await exchangeAccessToken(ctx, cfg);
      if ("error" in tok) return fail(tok.error);
      const headers = { "x-amz-access-token": tok.accessToken };
      // 1) Search the definitions for bag types on the US marketplace.
      let candidates: { name: string; displayName: string }[] = [];
      if (!args.productType.trim()) {
        const seen = new Set<string>();
        for (const kw of ["handbag", "bag"]) {
          const url = `${NA_ENDPOINT}/definitions/2020-09-01/productTypes?marketplaceIds=${US_MARKETPLACE_ID}&keywords=${encodeURIComponent(kw)}&locale=en_US`;
          let res: { status: number; body: unknown };
          try {
            res = await fetchJsonRetry(url, { headers });
          } catch (e) {
            return fail(
              scrubSecrets(
                `查询产品类型失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
                cfg,
              ),
            );
          }
          if (res.status < 200 || res.status >= 300)
            return fail(
              scrubSecrets(
                `查询产品类型失败：${spApiErrorDetail(res.body, res.status)}`,
                cfg,
              ),
            );
          const list = (res.body as { productTypes?: unknown } | null)?.productTypes;
          if (Array.isArray(list)) {
            for (const raw of list) {
              const o = raw as { name?: unknown; displayName?: unknown } | null;
              if (typeof o?.name !== "string" || seen.has(o.name)) continue;
              seen.add(o.name);
              candidates.push({
                name: o.name,
                displayName: typeof o.displayName === "string" ? o.displayName : o.name,
              });
            }
          }
          if (candidates.some((c) => c.name === "HANDBAG")) break;
        }
      }
      // 2) Choose: a forced name wins; otherwise HANDBAG when Amazon
      // returned it; otherwise the single candidate; otherwise stop and
      // report the candidates instead of guessing.
      let chosen: { name: string; displayName: string } | null = null;
      if (args.productType.trim()) {
        const name = args.productType.trim();
        chosen = candidates.find((c) => c.name === name) ?? { name, displayName: name };
      } else if (candidates.some((c) => c.name === "HANDBAG")) {
        chosen = candidates.find((c) => c.name === "HANDBAG") ?? null;
      } else if (candidates.length === 1) {
        chosen = candidates[0] ?? null;
      }
      if (!chosen)
        return fail(
          candidates.length === 0
            ? "产品类型定义搜索没有返回任何候选（handbag / bag 都没查到），未做任何假定。"
            : `产品类型有多个候选且不含 HANDBAG，未擅自选定：${candidates.map((c) => c.name).join("、")}。确认后带 productType 参数再调用。`,
          candidates,
        );
      // 3) Fetch the type's definition and parse the attribute schema.
      let genericKeyword: KeywordRules | null = null;
      let requiredAttributes: string[] = [];
      let schemaNote = "";
      const defUrl = `${NA_ENDPOINT}/definitions/2020-09-01/productTypes/${encodeURIComponent(chosen.name)}?marketplaceIds=${US_MARKETPLACE_ID}${cfg.sellerId ? `&sellerId=${encodeURIComponent(cfg.sellerId)}` : ""}&productTypeVersion=LATEST&requirements=LISTING&locale=en_US`;
      let defRes: { status: number; body: unknown } | null = null;
      try {
        defRes = await fetchJsonRetry(defUrl, { headers });
      } catch (e) {
        return fail(
          scrubSecrets(
            `读取产品类型定义失败（已自动重试一次）：${e instanceof Error ? e.message : String(e)}`,
            cfg,
          ),
          candidates,
        );
      }
      if (defRes.status < 200 || defRes.status >= 300)
        return fail(
          scrubSecrets(
            `读取产品类型定义失败：${spApiErrorDetail(defRes.body, defRes.status)}`,
            cfg,
          ),
          candidates,
        );
      const defBody = defRes.body as {
        requirements?: unknown;
        schema?: { link?: unknown } | null;
      } | null;
      if (Array.isArray(defBody?.requirements))
        requiredAttributes = defBody.requirements.filter(
          (x): x is string => typeof x === "string",
        );
      const schemaObj = defBody?.schema as { link?: unknown } | null | undefined;
      // The definition's schema link comes back either as a plain URL
      // string or as a Link object ({ resource, verb }) depending on the
      // API version — accept both.
      let schemaLink = "";
      if (typeof schemaObj?.link === "string") schemaLink = schemaObj.link;
      else if (schemaObj?.link != null && typeof schemaObj.link === "object") {
        const resource = (schemaObj.link as { resource?: unknown }).resource;
        if (typeof resource === "string") schemaLink = resource;
      }
      if (schemaLink) {
        try {
          // The schema link is a pre-signed URL Amazon returns; fetching
          // it needs no credentials and returns the JSON schema document.
          const schemaRes = await fetchJson(schemaLink, {});
          const doc = schemaRes.body as {
            properties?: Record<string, unknown>;
            required?: unknown;
          } | null;
          // Read the limits from the attribute node's canonical spots
          // (maxItems on the array node; items.properties.value.maxLength
          // for the per-value length). The recursive value search is only
          // a cross-check: its result is used solely when it finds
          // exactly ONE distinct length in the node — an ambiguous or
          // missing limit is treated as unknown and falls back to
          // Amazon's generic value, so the stored limits, the note and
          // the splitter can never disagree.
          const gkNode = findAttrNode(doc, "generic_keyword");
          let foundMaxItems: number | null = null;
          let foundMaxLength: number | null = null;
          let lengthFromNested = false;
          if (gkNode) {
            if (typeof gkNode["maxItems"] === "number")
              foundMaxItems = gkNode["maxItems"] as number;
            const items = gkNode["items"];
            if (items != null && typeof items === "object" && !Array.isArray(items)) {
              const props = (items as Record<string, unknown>)["properties"];
              if (props != null && typeof props === "object" && !Array.isArray(props)) {
                const v = (props as Record<string, unknown>)["value"];
                if (v != null && typeof v === "object" && !Array.isArray(v)) {
                  const ml = (v as Record<string, unknown>)["maxLength"];
                  if (typeof ml === "number") foundMaxLength = ml;
                }
              }
            }
            if (foundMaxLength == null) {
              const nested = findValueMaxLength(gkNode);
              if (nested != null) {
                foundMaxLength = nested;
                lengthFromNested = true;
              }
            }
          }
          const noteParts: string[] = [];
          if (foundMaxItems == null)
            noteParts.push("条数上限未在定义中声明，按亚马逊通用值 5 条");
          if (foundMaxLength == null)
            noteParts.push("每条长度上限未在定义中声明，按亚马逊通用值 250 字符");
          else if (lengthFromNested)
            noteParts.push(
              `每条长度上限 ${foundMaxLength} 字符取自定义 schema 的嵌套位置（非标准位置，建议试点提交后核对）`,
            );
          if (foundMaxItems != null || foundMaxLength != null) {
            genericKeyword = {
              maxItems: foundMaxItems != null && foundMaxItems > 0 ? foundMaxItems : 5,
              maxLength:
                foundMaxLength != null && foundMaxLength > 0 ? foundMaxLength : 250,
            };
            if (noteParts.length > 0)
              schemaNote = `generic_keyword：${noteParts.join("；")}。`;
          } else {
            schemaNote =
              "定义 schema 里没读到 generic_keyword 的条数/长度上限，预览/提交将按亚马逊通用 5 条 × 250 字符拆分并给出警告。";
          }
          if (requiredAttributes.length === 0 && Array.isArray(doc?.required))
            requiredAttributes = doc.required.filter(
              (x): x is string => typeof x === "string",
            );
        } catch {
          schemaNote =
            "定义 schema 文档拉取失败，generic_keyword 上限未知，预览/提交将按亚马逊通用 5 条 × 250 字符拆分并给出警告。";
        }
      } else {
        schemaNote = "定义没有返回 schema 链接，generic_keyword 上限未知。";
      }
      const resolvedAt = new Date().toISOString();
      await setSetting(ctx, PRODUCT_TYPE_KEY.name, chosen.name);
      await setSetting(ctx, PRODUCT_TYPE_KEY.displayName, chosen.displayName);
      await setSetting(ctx, PRODUCT_TYPE_KEY.resolvedAt, resolvedAt);
      await setSetting(
        ctx,
        PRODUCT_TYPE_KEY.constraints,
        JSON.stringify({ genericKeyword, requiredAttributes }),
      );
      const submitted = ["item_name", "bullet_point", "product_description", "generic_keyword"];
      ctx.invalidateQueries();
      return {
        ok: true,
        error: null,
        productType: chosen.name,
        displayName: chosen.displayName,
        candidates,
        genericKeywordMaxItems: genericKeyword?.maxItems ?? null,
        genericKeywordMaxLength: genericKeyword?.maxLength ?? null,
        requiredAttributes,
        missingRequired: requiredAttributes.filter((a) => !submitted.includes(a)),
        schemaNote,
        resolvedAt,
      };
    },
  }),

  previewSubmit: defineAction({
    description:
      "Shows the exact Listings Items API PATCH body (productType + JSON Patch operations replacing only /attributes/item_name, /attributes/bullet_point, /attributes/product_description and /attributes/generic_keyword on the existing Amazon listing) that WOULD be submitted for one listing (pass id) or for every syncStatus=ready listing (omit id) — built from the ERP's saved fields as-is (item_name=title, bullet_point=saved bullets verbatim, product_description=description, generic_keyword=search terms split per the resolved product type definition) plus per-listing warnings. It NEVER calls Amazon and never changes any saved field.",
    request: z.object({
      id: z.number().int().positive().nullable().default(null),
    }),
    response: z.object({
      productType: z.string().nullable(),
      productTypeError: z.string().nullable(),
      items: z.array(
        z.object({
          id: z.number(),
          asin: z.string(),
          sku: z.string(),
          syncStatus: z.string(),
          body: z.record(z.string(), z.unknown()).nullable(),
          warnings: z.array(z.string()),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const pt = await loadProductType(ctx);
      let rows: ListingRow[];
      if (args.id != null) {
        rows = await db
          .select()
          .from(schema.listings)
          .where(eq(schema.listings.id, args.id));
      } else {
        rows = await db
          .select()
          .from(schema.listings)
          .where(eq(schema.listings.syncStatus, "ready"))
          .orderBy(schema.listings.id);
      }
      const productTypeError = pt
        ? null
        : "产品类型尚未查询：先调用 resolveProductType（或在「亚马逊连接」里点「查询产品类型」），预览才会生成请求体。";
      return {
        productType: pt?.name ?? null,
        productTypeError,
        items: rows.map((row) => {
          if (!pt)
            return {
              id: row.id,
              asin: row.asin,
              sku: row.sku,
              syncStatus: row.syncStatus,
              body: null,
              warnings: [] as string[],
            };
          const { body, warnings } = buildSubmitBody(row, pt);
          const allWarnings = [...warnings];
          if (row.syncStatus !== "ready")
            allWarnings.push(`该 listing 尚未标记为待提交（当前 ${row.syncStatus}），批量提交不会包含它`);
          if (!row.sku.trim()) allWarnings.push("SKU 为空，无法提交");
          return {
            id: row.id,
            asin: row.asin,
            sku: row.sku,
            syncStatus: row.syncStatus,
            body: body as unknown as Record<string, unknown>,
            warnings: allWarnings,
          };
        }),
      };
    },
  }),

  submitListing: defineAction({
    description:
      "Submits ONE listing to Amazon via the Listings Items API (PATCH /listings/2021-08-01/items/{sellerId}/{sku} — a JSON Patch partial update replacing only the four text attributes item_name, bullet_point, product_description, generic_keyword on the existing listing, so Amazon does not re-validate the product type's other required attributes) using the body previewSubmit shows, and records Amazon's submissionId, status and issues on the listing. With id omitted it submits the NEXT syncStatus=ready listing that has never been submitted (lowest id first) — built for an external scheduler that calls it once per interval to drain the ready queue one listing at a time; when nothing is left it returns an explanatory result instead of throwing. Only syncStatus=ready listings are submitted. A 429 is retried once after a 2s backoff. The result never contains any credential value.",
    request: z.object({
      id: z.number().int().positive().nullable().default(null),
    }),
    response: submitResultShape,
    async handler(ctx, args) {
      const cfg = await loadSpApiConfig(ctx);
      const pt = await loadProductType(ctx);
      const result = await submitOneListing(ctx, cfg, pt, args.id);
      ctx.invalidateQueries();
      return result;
    },
  }),

  submitReadyListings: defineAction({
    description:
      "Submits every syncStatus=ready listing to Amazon via the Listings Items API (PATCH partial update of the four text attributes, same as submitListing) in small batches: batchSize listings back to back (default 2), then a pause of intervalSeconds (default 10 — about 12 per minute, so 200 listings take roughly 17 minutes), both configurable. Each listing's submissionId, status and issues are recorded on it as it goes, and the response reports every listing's outcome. A 429 per listing is retried once after a 2s backoff. For a slower cadence, an external scheduler calling submitListing (next-ready mode) once per interval drains the same queue one listing at a time.",
    request: z.object({
      intervalSeconds: z.number().min(0).max(3600).default(10),
      batchSize: z.number().int().min(1).max(50).default(2),
    }),
    response: z.object({
      total: z.number(),
      accepted: z.number(),
      invalid: z.number(),
      failed: z.number(),
      intervalSeconds: z.number(),
      batchSize: z.number(),
      results: z.array(submitResultShape),
      // Failure roll-up: every listing that did not come back ACCEPTED —
      // which listing, and the error Amazon (or the request layer)
      // returned — so each one can be fixed and resent individually. A
      // single failure never stops the batch; it is skipped and recorded
      // here and in `results`.
      failures: z.array(
        z.object({
          id: z.number(),
          asin: z.string(),
          sku: z.string(),
          status: z.string().nullable(),
          error: z.string().nullable(),
          issues: z.array(submissionIssueShape),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const cfg = await loadSpApiConfig(ctx);
      const pt = await loadProductType(ctx);
      const ready = await db
        .select()
        .from(schema.listings)
        .where(eq(schema.listings.syncStatus, "ready"))
        .orderBy(schema.listings.id);
      const results: SubmitResult[] = [];
      for (let i = 0; i < ready.length; i++) {
        const row = ready[i];
        if (!row) continue;
        // Pause between batches, not between individual listings.
        if (i > 0 && i % args.batchSize === 0 && args.intervalSeconds > 0)
          await new Promise((r) => setTimeout(r, args.intervalSeconds * 1000));
        try {
          results.push(await submitOneListing(ctx, cfg, pt, row.id));
        } catch (e) {
          results.push({
            ok: false,
            error: scrubSecrets(e instanceof Error ? e.message : String(e), cfg),
            id: row.id,
            asin: row.asin,
            sku: row.sku,
            submissionId: null,
            status: null,
            issues: [],
            warnings: [],
            submittedAt: null,
          });
        }
      }
      ctx.invalidateQueries();
      return {
        total: results.length,
        accepted: results.filter((r) => r.ok && r.status === "ACCEPTED").length,
        invalid: results.filter((r) => r.ok && r.status !== "ACCEPTED").length,
        failed: results.filter((r) => !r.ok).length,
        intervalSeconds: args.intervalSeconds,
        batchSize: args.batchSize,
        results,
        failures: results
          .filter((r) => !r.ok || (r.status != null && r.status !== "ACCEPTED"))
          .map((r) => ({
            id: r.id,
            asin: r.asin,
            sku: r.sku,
            status: r.status,
            error: r.error,
            issues: r.issues,
          })),
      };
    },
  }),

  checkSubmissionStatus: defineAction({
    description:
      "Polls Amazon for the outcome of previous Listings submissions (GET /listings/2021-08-01/submissions/{submissionId}?marketplaceIds=ATVPDKIKX0DER, the documented shape) for the given listing ids — or for every listing that has a submissionId when ids is omitted — and reports each one's status (ACCEPTED / INVALID / …) and the issues Amazon returned, updating the status and issues recorded on each listing. IMPORTANT: Amazon currently denies the submissions operation itself for this app (403 at the operation level, verified with fake ids and fresh tokens while item reads/writes succeed — the operation is gated separately in the app's Amazon-side authorization). When that happens, each result's outcome is instead verified live by reading the listing back via getListingsItem and comparing the four submitted attributes: all matching means the submission took effect (recorded ACCEPTED), otherwise the recorded submit-time verdict is kept, and the result's note field explains the denial and the read-back outcome. Listings without a submission record are reported as such without calling Amazon.",
    request: z.object({
      ids: z.array(z.number().int().positive()).max(500).default([]),
    }),
    response: z.object({
      total: z.number(),
      results: z.array(submissionStatusShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const cfg = await loadSpApiConfig(ctx);
      let rows: ListingRow[];
      if (args.ids.length > 0) {
        rows = await db
          .select()
          .from(schema.listings)
          .where(inArray(schema.listings.id, args.ids));
      } else {
        const all = await db
          .select()
          .from(schema.listings)
          .orderBy(schema.listings.id);
        rows = all.filter((r) => r.submissionId != null);
      }
      const results: SubmissionStatusResult[] = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;
        if (i > 0) await new Promise((r) => setTimeout(r, 350));
        try {
          results.push(await checkOneSubmission(ctx, cfg, row));
        } catch (e) {
          results.push({
            id: row.id,
            asin: row.asin,
            sku: row.sku,
            submissionId: row.submissionId,
            status: row.submissionStatus,
            issues: parseStoredIssues(row.submissionIssues),
            error: scrubSecrets(e instanceof Error ? e.message : String(e), cfg),
            note: null,
          });
        }
      }
      if (results.some((r) => r.error == null)) ctx.invalidateQueries();
      return { total: results.length, results };
    },
  }),
} satisfies ActionsModule;
