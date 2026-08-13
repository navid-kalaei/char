CREATE TABLE "creator_portrait_batch" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"lineage_id" text NOT NULL,
	"status" text NOT NULL,
	"requested" integer NOT NULL,
	"image_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint,
	"failure" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "creator_portrait_batch_status" CHECK (status IN ('queued', 'done', 'failed')),
	CONSTRAINT "creator_portrait_batch_requested" CHECK (requested > 0),
	CONSTRAINT "creator_portrait_batch_images_arr" CHECK (jsonb_typeof(image_ids) = 'array'::text)
);
--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind";--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "reserve_id" text;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "charge" text;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "look" text;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "portrait_model_id" text;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "portrait_seed" integer;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "lore_book_id" text;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "lore_entry_ids" jsonb;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "prev_lore" jsonb;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "next_attempt_at" bigint;--> statement-breakpoint
ALTER TABLE "creator_build" ADD COLUMN "watched_at" bigint;--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" ADD CONSTRAINT "creator_portrait_batch_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_portrait_batch_live_uq" ON "creator_portrait_batch" USING btree ("lineage_id") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "creator_portrait_batch_lease_idx" ON "creator_portrait_batch" USING btree ("next_attempt_at") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "creator_portrait_batch_user_idx" ON "creator_portrait_batch" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "creator_build_lease_idx" ON "creator_build" USING btree ("next_attempt_at") WHERE next_attempt_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "creator_build" ADD CONSTRAINT "creator_build_charge" CHECK (charge IS NULL OR charge IN ('held', 'settled', 'refunded'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind" CHECK (kind IN ('reacted', 'commented', 'forked', 'fork_published', 'remixed', 'remix_published', 'content_removed', 'character_updated', 'build_ready'));