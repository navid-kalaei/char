DROP INDEX "creator_idea_user_opened_idx";--> statement-breakpoint
ALTER TABLE "creator_suggestion" ADD COLUMN "skipped_at" bigint;--> statement-breakpoint
CREATE INDEX "creator_idea_user_created_idx" ON "creator_idea" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
-- Backfill: every already-skipped card gets a skip time, so the read filter's
-- "aged out of this session" test is true/false for it rather than NULL (which
-- would hide it forever). created_at is the only honest stand-in we have, and it
-- is always older than the window, so existing skips re-enter the deck at once.
UPDATE "creator_suggestion" SET "skipped_at" = "created_at" WHERE "status" = 'skipped' AND "skipped_at" IS NULL;