-- Down for 0050_wide_maestro — Creator v2 slice 3: the build pipeline.
-- Dropping the batch table takes its indexes, CHECKs and FK with it; the
-- creator_build columns and the notification kind CHECK are reverted in place.
DROP TABLE IF EXISTS "creator_portrait_batch";
DROP INDEX IF EXISTS "creator_build_lease_idx";
ALTER TABLE "creator_build" DROP CONSTRAINT IF EXISTS "creator_build_charge";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "reserve_id";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "charge";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "look";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "portrait_model_id";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "portrait_seed";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "lore_book_id";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "lore_entry_ids";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "prev_lore";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "attempts";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "next_attempt_at";
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "watched_at";
-- Restore the pre-0050 kind list (build_ready removed). Any build_ready rows
-- would violate the restored CHECK, so they are deleted first — they are
-- creator-era notifications a rollback deliberately forgets.
DELETE FROM "notification" WHERE kind = 'build_ready';
ALTER TABLE "notification" DROP CONSTRAINT IF EXISTS "notification_kind";
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind" CHECK (kind IN ('reacted', 'commented', 'forked', 'fork_published', 'remixed', 'remix_published', 'content_removed', 'character_updated'));
