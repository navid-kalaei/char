-- Inverse of 0089: drops the body-hash column and its index. The publish
-- duplicate gate falls back to the exact card_id match only.
DROP INDEX IF EXISTS "character_card_body_hash_idx";--> statement-breakpoint
ALTER TABLE "character_card" DROP COLUMN IF EXISTS "body_hash";
