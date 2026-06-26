-- Down for 0004_shocking_wrecker (character lineage tables + chat.lineage_id).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
DROP INDEX IF EXISTS "character_lineage_history_lineage_idx";
DROP INDEX IF EXISTS "character_lineage_user_idx";
ALTER TABLE "chat" DROP COLUMN IF EXISTS "lineage_id";
DROP TABLE IF EXISTS "character_lineage_history";
DROP TABLE IF EXISTS "character_lineage";
