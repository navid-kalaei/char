-- Inverse of 0041_cuddly_the_fallen.sql. Drops the short-id URL aliases; every
-- internal key is the UUID PK, so nothing references these columns and no row
-- is touched. Short URLs minted while the migration was live die with it (the
-- UUID URLs they 308'd from keep working).
DROP INDEX IF EXISTS "chat_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "character_lineage_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "lorebook_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "persona_short_id_uq";--> statement-breakpoint
ALTER TABLE "chat" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "character_lineage" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "lorebook" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "persona" DROP COLUMN IF EXISTS "short_id";
