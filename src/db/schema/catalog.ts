import { pgTable, check, text, jsonb, bigint } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { StoredCatalogDoc } from "../../lib/billing/char-catalog";
import type { StoredImageCatalogDoc } from "../../lib/images/image-catalog";

// billing/char-catalog.ts → docStore. Singleton (id = "global") that makes
// Postgres the source of truth for the managed-inference catalog (item #17). The
// stored doc keeps the catalog plaintext but the credentials block encrypted
// (`credentials_enc`) — see StoredCatalogDoc. The YAML file becomes seed-only.
// Explicit declaration (the dynamic ${t} doc-store name can't be a Drizzle table);
// the named CHECK is emitted into the migration.

export const charCatalog = pgTable(
  "char_catalog",
  {
    id: text().primaryKey().notNull(),
    data: jsonb().$type<StoredCatalogDoc>().notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  () => [check("char_catalog_data_obj", sql`jsonb_typeof(data) = 'object'::text`)],
);

// images/image-catalog.ts → docStore. Same shape/mechanics as char_catalog, but
// a SEPARATE singleton (id = "global") for the image-generation roster (community
// slice 2b, image-generator.md §2) — an image model's row (per-image price,
// render params, checkpoint) shares nothing with a text model's, so the docs
// stay independent rather than bolted together.
export const imageCatalog = pgTable(
  "image_catalog",
  {
    id: text().primaryKey().notNull(),
    data: jsonb().$type<StoredImageCatalogDoc>().notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  () => [check("image_catalog_data_obj", sql`jsonb_typeof(data) = 'object'::text`)],
);
