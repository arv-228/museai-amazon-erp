// Amazon Haul ERP schema.
//
// `listings` holds the current saved state of one ASIN's listing content
// (the fields SP-API's Listings/Catalog items expose). Images live in
// `listing_images`, one row per Catalog slot (MAIN + PT01..PT08), either an
// external URL (as Catalog returns) or an uploaded file stored as a blob.
// `listing_drafts` holds at most one pending draft per listing (AI-generated
// or manual) that must be confirmed before it replaces the saved fields.
// `listing_versions` snapshots the saved fields + image slots before every
// publish so any earlier state can be restored.
//
// The submission columns on `listings` record the latest SP-API Listings
// submission attempt for that SKU: the submissionId Amazon returned, its
// status (ACCEPTED / INVALID / … as Amazon reports it, or FAILED when the
// request itself failed), the issues Amazon returned (JSON), and when it
// was submitted. They are written only by the submit actions and are never
// touched by editing, drafts or refreshes.

import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const listings = sqliteTable("listings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  asin: text("asin").notNull().unique(),
  sku: text("sku").notNull().default(""),
  model: text("model").notNull().default(""),
  color: text("color").notNull().default(""),
  status: text("status", { enum: ["active", "inactive"] })
    .notNull()
    .default("active"),
  // "local" = only stored here; "draft" = unpublished changes exist;
  // "ready" = confirmed, waiting for SP-API submission once connected.
  syncStatus: text("sync_status", { enum: ["local", "draft", "ready"] })
    .notNull()
    .default("local"),
  title: text("title").notNull().default(""),
  highlights: text("highlights").notNull().default(""),
  description: text("description").notNull().default(""),
  // JSON array of strings.
  bullets: text("bullets").notNull().default("[]"),
  searchTerms: text("search_terms").notNull().default(""),
  price: real("price"),
  currency: text("currency").notNull().default("USD"),
  // Latest SP-API Listings submission for this SKU (see header comment).
  submissionId: text("submission_id"),
  submissionStatus: text("submission_status"),
  // JSON array of { code, message, severity, attributeNames }.
  submissionIssues: text("submission_issues").notNull().default("[]"),
  submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const listingImages = sqliteTable(
  "listing_images",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    listingId: integer("listing_id")
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(), // MAIN | PT01..PT08
    kind: text("kind", { enum: ["url", "upload"] }).notNull(),
    url: text("url"), // external image URL when kind = "url"
    blobKey: text("blob_key"), // ctx.blobs key when kind = "upload"
    mimeType: text("mime_type"),
    width: integer("width"),
    height: integer("height"),
    // Latest AI image-check verdict (white background / product-only), if run.
    aiNote: text("ai_note"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("listing_images_listing_slot").on(t.listingId, t.slot)],
);

export const listingDrafts = sqliteTable("listing_drafts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  listingId: integer("listing_id")
    .notNull()
    .references(() => listings.id, { onDelete: "cascade" }),
  source: text("source", { enum: ["ai", "manual"] }).notNull(),
  // JSON object with title/highlights/description/bullets/searchTerms.
  fields: text("fields").notNull(),
  // JSON array of { slot, note } image observations from the AI pass.
  imageNotes: text("image_notes").notNull().default("[]"),
  rationale: text("rationale").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const listingVersions = sqliteTable("listing_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  listingId: integer("listing_id")
    .notNull()
    .references(() => listings.id, { onDelete: "cascade" }),
  note: text("note").notNull().default(""),
  // JSON snapshot: { fields: {...}, images: [{slot, kind, url, blobKey, mimeType, width, height}] }
  snapshot: text("snapshot").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull().default(""),
});
