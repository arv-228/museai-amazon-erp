// Client-side mirror of the server validation rules, for live feedback
// while typing. The server re-checks on save and its result wins.

export interface FieldsLike {
  title: string;
  highlights: string;
  description: string;
  bullets: string[];
  searchTerms: string;
}

export interface ImageLike {
  slot: string;
  kind: string;
  mimeType: string | null;
  width: number | null;
  height: number | null;
}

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

export function validateFields(
  fields: FieldsLike,
  model: string,
  images: ImageLike[],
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
  const titleWords = new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4),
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
