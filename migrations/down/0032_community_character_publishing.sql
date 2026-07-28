-- Inverse of 0032_community_character_publishing.sql (community slice 5a).
-- DESTRUCTIVE: dropping `published_character_version` discards the whole version
-- history of every published character — the seq-1 rows re-derive from the
-- catalog (that is the migration's own backfill), but every version published
-- SINCE is gone, and with it the only record of which card_id an old `/c/[id]?v=N`
-- link or a lagging chat was pinned to. Dropping `removed_*` resurrects every
-- tombstoned character page. Schema rollback tool only; for real recovery,
-- restore a backup.
DROP TABLE IF EXISTS "published_character_version";
ALTER TABLE "published_character" DROP CONSTRAINT IF EXISTS "published_character_removed_pair";
ALTER TABLE "published_character" DROP CONSTRAINT IF EXISTS "published_character_removed_kind";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "removed_kind";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "removed_at";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "view_count";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "chat_started_count";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "featured_at";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "current_seq";
