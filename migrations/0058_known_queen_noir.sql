-- Creator domain rework (2026-08-19): the build row becomes a CAST MEMBER with
-- its own identity (id + short_id — the [memberRef] every creator URL carries)
-- instead of being keyed by the character's lineage. DROP+CREATE, not a
-- rename (the 0019 precedent): old creator_build rows are workflow state for
-- in-flight/abandoned builds, not a source of truth — owner accepted the data
-- loss (an interrupted build is re-buildable from its idea; finished
-- characters live in character_lineage and are untouched).
CREATE TABLE "creator_cast_member" (
	"id" text PRIMARY KEY NOT NULL,
	"short_id" text NOT NULL,
	"user_id" text NOT NULL,
	"idea_id" text NOT NULL,
	"lineage_id" text NOT NULL,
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
	CONSTRAINT "creator_cast_member_status" CHECK (status IN ('draft', 'ready')),
	CONSTRAINT "creator_cast_member_sections_obj" CHECK (jsonb_typeof(sections) = 'object'::text),
	CONSTRAINT "creator_cast_member_charge" CHECK (charge IS NULL OR charge IN ('held', 'settled', 'refunded'))
);
--> statement-breakpoint
ALTER TABLE "creator_build" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "creator_build" CASCADE;--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" DROP CONSTRAINT "creator_portrait_batch_lineage_fkey";
--> statement-breakpoint
DROP INDEX "creator_portrait_batch_live_uq";--> statement-breakpoint
-- Hand-written: member_id is NOT NULL with no default, so surviving batch rows
-- (queued/finished "↻ 2 more" taps) must go — they belonged to builds whose
-- rows the DROP above just removed anyway.
DELETE FROM "creator_portrait_batch";--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" ADD COLUMN "member_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "creator_cast_member" ADD CONSTRAINT "creator_cast_member_idea_fkey" FOREIGN KEY ("idea_id") REFERENCES "public"."creator_idea"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_cast_member" ADD CONSTRAINT "creator_cast_member_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_cast_member_short_id_uq" ON "creator_cast_member" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_cast_member_lineage_uq" ON "creator_cast_member" USING btree ("lineage_id");--> statement-breakpoint
CREATE INDEX "creator_cast_member_idea_idx" ON "creator_cast_member" USING btree ("idea_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_cast_member_user_idx" ON "creator_cast_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "creator_cast_member_lease_idx" ON "creator_cast_member" USING btree ("next_attempt_at") WHERE next_attempt_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" ADD CONSTRAINT "creator_portrait_batch_member_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."creator_cast_member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_portrait_batch_live_uq" ON "creator_portrait_batch" USING btree ("member_id") WHERE status = 'queued';--> statement-breakpoint
ALTER TABLE "creator_portrait_batch" DROP COLUMN "lineage_id";