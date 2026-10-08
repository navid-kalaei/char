ALTER TABLE "moderation_action" DROP CONSTRAINT IF EXISTS "moderation_action_action";
ALTER TABLE "moderation_action" ADD CONSTRAINT "moderation_action_action" CHECK (action IN ('dismiss', 'remove', 'ban'));
DROP INDEX IF EXISTS "legal_hold_hash_active_idx";
DROP INDEX IF EXISTS "legal_hold_user_active_idx";
DROP TABLE IF EXISTS "legal_hold";
