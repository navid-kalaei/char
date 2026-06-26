CREATE TABLE "character_lineage" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"current_card_id" text NOT NULL,
	"source" text NOT NULL,
	"tags_override" jsonb,
	"added_at" bigint NOT NULL,
	CONSTRAINT "character_lineage_tags_arr" CHECK ((tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text))
);
--> statement-breakpoint
CREATE TABLE "character_lineage_history" (
	"lineage_id" text NOT NULL,
	"card_id" text NOT NULL,
	"seq" integer NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "character_lineage_history_pkey" PRIMARY KEY("lineage_id","seq")
);
--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "lineage_id" text;--> statement-breakpoint
CREATE INDEX "character_lineage_user_idx" ON "character_lineage" USING btree ("user_id","added_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "character_lineage_history_lineage_idx" ON "character_lineage_history" USING btree ("lineage_id","seq");