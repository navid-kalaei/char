-- Inverse of 0028_persona_publishing.sql (community slice 3a).
--
-- This file was MISSING when 0028 shipped, which turned main's CI red: the
-- rollback round-trip check (`scripts/db-rollback-roundtrip.mjs`) rolls back the
-- LATEST migration, and with no down file there was nothing to roll back to.
--
-- Order matters: the version table FKs to the parent, so it goes first.
-- DESTRUCTIVE — this discards every published persona and every frozen version
-- (including the avatar byte copies that pinned snapshots serve). Publishing is
-- irreversible by product design (§1.3), so in anything but a throwaway/CI
-- database, restore a backup instead of rolling this back.
DROP TABLE IF EXISTS "published_persona_version";
DROP TABLE IF EXISTS "published_persona";
ALTER TABLE "persona" DROP COLUMN IF EXISTS "based_on_public_id";
ALTER TABLE "persona" DROP COLUMN IF EXISTS "based_on_seq";
-- Better-Auth-owned `user` table (added by hand-SQL in the up migration, so
-- dropped by hand here too — drizzle-kit never saw these).
DROP INDEX IF EXISTS "user_avatar_image_hash_idx";
ALTER TABLE "user" DROP COLUMN IF EXISTS "avatar_image_hash";
