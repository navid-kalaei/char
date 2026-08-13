-- Down for 0048_lively_maddog (Character Creator v2 slice 1: the idea →
-- suggestion → build data layer).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
--
-- DESTRUCTIVE: dropping creator_idea discards every idea sentence a user typed,
-- along with the suggestions and build provenance that cascade off it. The
-- characters themselves are UNAFFECTED — they live in character_lineage /
-- character_card and only lose their "which idea did this come from" stamp, so
-- rolling back degrades the creator's cast view rather than the library.
-- Drop children first: both carry FKs into creator_idea.
DROP TABLE IF EXISTS "creator_build";
DROP TABLE IF EXISTS "creator_suggestion";
DROP TABLE IF EXISTS "creator_idea";
