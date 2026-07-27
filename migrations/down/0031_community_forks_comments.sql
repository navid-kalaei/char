-- Inverse of 0031_community_forks_comments.sql (community slice 4b).
-- DESTRUCTIVE: dropping `comment` discards every comment and reply (they are
-- tombstoned, never deleted, precisely so a chain keeps its trail) and dropping
-- the chat columns discards every fork's provenance — a published fork's own
-- `fork_of_*` stamp survives (it lives on published_chat, 0030), so the
-- Continuations shelf is unaffected, but "which private chat came from where" is
-- gone. Schema rollback tool only; for real recovery, restore a backup.
DROP INDEX IF EXISTS "published_chat_fork_idx";
DROP TABLE IF EXISTS "comment";
ALTER TABLE "chat" DROP COLUMN IF EXISTS "forked_from_seq";
ALTER TABLE "chat" DROP COLUMN IF EXISTS "forked_from_published_chat_id";
