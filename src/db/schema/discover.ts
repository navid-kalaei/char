import { pgTable, primaryKey, text, integer } from "drizzle-orm/pg-core";

// discover-ranking-store.ts

/**
 * The Discover rankings, MATERIALISED so the search query can sort by them in
 * SQL (server-side-search migration, Prompt 3). Every row is written by the
 * ONE cached getter that computes that ranking for the page
 * (`getCharacterPopularityMap`, `getTrendingRanking`, `getEngagingRanking`,
 * the segment getters — `discover-ranking-store.ts`), so the unfiltered grid
 * and a search can disagree by at most one `DISCOVER_REVALIDATE_SEC` window.
 *
 * `score`: higher is better for EVERY kind. Popularity stores the distinct
 * chatter count; a ranked list (trending / engaging / a segment) stores
 * `DISCOVER_SHELF_SIZE - position`, so `ORDER BY score DESC NULLS LAST` is the
 * list's own order with the unranked long tail after it.
 *
 * A cache, never a source: nothing reads it except `discover-search.ts`, and
 * the refresh replaces a kind wholesale, so a stale or empty table degrades a
 * sort to its tie-break (name), exactly as the page degrades when a ranking's
 * query fails (`shelfFallback`).
 */
export const discoverRanking = pgTable(
  "discover_ranking",
  {
    kind: text().notNull(),
    publicId: text("public_id").notNull(),
    score: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.kind, table.publicId] })],
);
