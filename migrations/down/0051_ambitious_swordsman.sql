-- Down for 0051_ambitious_swordsman (Creator v2 slice 1 conformance pass:
-- strict newest-first shelf + session-scoped skip).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
--
-- Restores the (user_id, last_opened_at) shelf index and drops skipped_at.
-- Dropping the column loses only WHEN a card was skipped — `status = 'skipped'`
-- (the pick-rate signal) is untouched, so rolling back costs the session window
-- and nothing else: skips revert to being hidden permanently.
DROP INDEX IF EXISTS "creator_idea_user_created_idx";
CREATE INDEX IF NOT EXISTS "creator_idea_user_opened_idx" ON "creator_idea" USING btree ("user_id","last_opened_at" DESC NULLS LAST);
ALTER TABLE "creator_suggestion" DROP COLUMN IF EXISTS "skipped_at";
