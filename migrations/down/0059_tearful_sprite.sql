-- Inverse of 0059_tearful_sprite.sql. Drops the six short-id API aliases; every
-- internal key is still the UUID PK and nothing references these columns, so no
-- row is touched. Short refs minted while the migration was live die with it —
-- and unlike 0041's page aliases there is no uuid fallback to fall back TO (the
-- API cutover was hard, §10 A2), so rolling back also means rolling back the
-- route files that read them.
DROP INDEX IF EXISTS "chat_memory_entity_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "creator_suggestion_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "lorebook_entry_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "generated_image_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "comment_short_id_uq";--> statement-breakpoint
DROP INDEX IF EXISTS "studio_turn_short_id_uq";--> statement-breakpoint
ALTER TABLE "chat_memory_entity" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "creator_suggestion" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "lorebook_entry" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "generated_image" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "comment" DROP COLUMN IF EXISTS "short_id";--> statement-breakpoint
ALTER TABLE "studio_turn" DROP COLUMN IF EXISTS "short_id";
