CREATE TABLE "published_image" (
	"public_id" text PRIMARY KEY NOT NULL,
	"source_image_id" text NOT NULL,
	"publisher_user_id" text NOT NULL,
	"character_public_id" text NOT NULL,
	"source_character_lineage_id" text NOT NULL,
	"hash" text NOT NULL,
	"explicit" boolean NOT NULL,
	"screen_verdict" text NOT NULL,
	"hidden_by_character_creator" boolean DEFAULT false NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"published_at" bigint NOT NULL,
	"removed_at" bigint,
	"removed_kind" text,
	CONSTRAINT "published_image_removed_kind" CHECK (removed_kind IS NULL OR removed_kind IN ('author', 'moderation', 'account')),
	CONSTRAINT "published_image_removed_pair" CHECK ((removed_at IS NULL) = (removed_kind IS NULL)),
	CONSTRAINT "published_image_verdict" CHECK (screen_verdict IN ('allow', 'flag'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "published_image_source_idx" ON "published_image" USING btree ("source_image_id");--> statement-breakpoint
CREATE INDEX "published_image_character_idx" ON "published_image" USING btree ("character_public_id","published_at") WHERE removed_at IS NULL;--> statement-breakpoint
CREATE INDEX "published_image_publisher_idx" ON "published_image" USING btree ("publisher_user_id","published_at") WHERE removed_at IS NULL;--> statement-breakpoint
CREATE INDEX "published_image_hash_idx" ON "published_image" USING btree ("hash");