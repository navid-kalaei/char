-- Promote `published_character` from a source→library-copy mapping into a
-- standalone Discover catalog over content-addressed `character_card` rows,
-- retiring the `PUBLIC_LIBRARY_USER_ID` pseudo-user model. The old mapping rows
-- are not the source of truth for what Discover shows (that was the library
-- account's lineages), so DROP + CREATE is clean; `backfillPublishedCatalog`
-- rebuilds the catalog at boot from the transitional library account.
DROP TABLE "published_character";--> statement-breakpoint
CREATE TABLE "published_character" (
	"public_id" text PRIMARY KEY NOT NULL,
	"card_id" text NOT NULL,
	"source_user_id" text NOT NULL,
	"source_lineage_id" text NOT NULL,
	"tags_override" jsonb,
	"archived_at" bigint,
	"published_at" bigint NOT NULL,
	CONSTRAINT "published_character_tags_arr" CHECK ((tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "published_character_source_idx" ON "published_character" USING btree ("source_user_id","source_lineage_id");--> statement-breakpoint
CREATE INDEX "published_character_live_idx" ON "published_character" USING btree ("archived_at") WHERE archived_at IS NULL;
