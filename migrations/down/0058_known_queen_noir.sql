-- DESTRUCTIVE (both directions of 0058 are): rolling back drops every
-- creator_cast_member row and every portrait batch — in-flight/abandoned
-- creator workflow state, re-buildable from the idea. Finished characters
-- (character_lineage + cards) are untouched. Recreates the pre-0058
-- lineage-keyed creator_build shape empty.
ALTER TABLE "creator_portrait_batch" DROP CONSTRAINT "creator_portrait_batch_member_fkey";--> statement-breakpoint
DROP INDEX "creator_portrait_batch_live_uq";--> statement-breakpoint
DELETE FROM "creator_portrait_batch";--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" ADD COLUMN "lineage_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" DROP COLUMN "member_id";--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" ADD CONSTRAINT "creator_portrait_batch_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_portrait_batch_live_uq" ON "creator_portrait_batch" USING btree ("lineage_id") WHERE status = 'queued';--> statement-breakpoint
DROP TABLE "creator_cast_member" CASCADE;--> statement-breakpoint
CREATE TABLE "creator_build" (
	"lineage_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"idea_id" text NOT NULL,
	"suggestion_id" text,
	"status" text NOT NULL,
	"sections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reserve_id" text,
	"charge" text,
	"price_micro" integer,
	"look" text,
	"portrait_model_id" text,
	"portrait_seed" integer,
	"lore_book_id" text,
	"lore_entry_ids" jsonb,
	"prev_lore" jsonb,
	"blueprint" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint,
	"watched_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "creator_build_status" CHECK (status IN ('draft', 'ready')),
	CONSTRAINT "creator_build_sections_obj" CHECK (jsonb_typeof(sections) = 'object'::text),
	CONSTRAINT "creator_build_charge" CHECK (charge IS NULL OR charge IN ('held', 'settled', 'refunded'))
);--> statement-breakpoint
ALTER TABLE "creator_build" ADD CONSTRAINT "creator_build_idea_fkey" FOREIGN KEY ("idea_id") REFERENCES "public"."creator_idea"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_build" ADD CONSTRAINT "creator_build_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "creator_build_idea_idx" ON "creator_build" USING btree ("idea_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_build_user_idx" ON "creator_build" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "creator_build_lease_idx" ON "creator_build" USING btree ("next_attempt_at") WHERE next_attempt_at IS NOT NULL;
