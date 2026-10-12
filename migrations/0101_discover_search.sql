-- Discover search in SQL (docs/roadmap/engineering/server-side-search-migration-prompts.md,
-- Prompt 3). Three pieces:
--
--  1. `published_character.search_text` — the haystack Discover's search reads
--     (`characterSearchFields` + the creator's @handle, lower-cased), written by
--     the ONE publish core at publish time and re-written on an admin tag edit
--     and a handle claim. It lives on the CATALOG row, not on
--     `published_character_version`: `listCatalog()` (what Discover reads) joins
--     exactly this table, search is over the CURRENT version of each live
--     character, and the liveness predicate + `tags_override` are here too. The
--     version row is append-only history and would index every superseded
--     snapshot for nothing. DEFAULT '' — the backfill is a Node pass with the
--     SAME function as the write path (`backfillSearchText` in src/lib/discover/search-text.ts, run
--     at boot and by `npm run discover:backfill-search-text`), never a SQL
--     re-spelling of the field list.
--  2. A pg_trgm GIN index over it, partial on the live predicate every search
--     carries. ILIKE '%term%' keeps the client/server semantics identical
--     (substring per term); tsvector would stem and prefix-match instead.
--     pg_trgm is already installed by 0100; the CREATE EXTENSION here keeps this
--     migration self-contained for a database that skipped it.
--  3. `discover_ranking` — the Discover rankings (popularity / trending /
--     engaging / segments) materialised by the page's own cached getters so
--     the search can ORDER BY them in SQL instead of sorting in Node.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TABLE "discover_ranking" (
	"kind" text NOT NULL,
	"public_id" text NOT NULL,
	"score" integer NOT NULL,
	CONSTRAINT "discover_ranking_kind_public_id_pk" PRIMARY KEY("kind","public_id")
);
--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "published_character_search_trgm" ON "published_character" USING gin ("search_text" gin_trgm_ops) WHERE archived_at IS NULL AND removed_at IS NULL;
