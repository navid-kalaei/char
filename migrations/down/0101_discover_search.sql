-- pg_trgm stays installed (0100's index depends on it).
DROP INDEX IF EXISTS "published_character_search_trgm";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "search_text";
DROP TABLE IF EXISTS "discover_ranking";
