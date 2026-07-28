CREATE TABLE "character_remix" (
	"lineage_id" text PRIMARY KEY NOT NULL,
	"source_public_id" text NOT NULL,
	"source_version_seq" integer NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "character_remix_source_idx" ON "character_remix" USING btree ("source_public_id");--> statement-breakpoint
CREATE INDEX "published_character_source_lineage_idx" ON "published_character" USING btree ("source_lineage_id");