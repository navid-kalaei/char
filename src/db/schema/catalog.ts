import { pgTable, check, text, jsonb, bigint } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { StoredCatalogDoc } from "../../lib/billing/char-catalog";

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
