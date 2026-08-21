-- Inverse of 0060_user_short_id.sql. Drops the humane user ref. Nothing
-- references it as a foreign key (the uuid PK is still the internal key), so no
-- row is touched — but every admin URL, page and API alike, resolves through it
-- after the cutover, so rolling this back means rolling back those builders too.
DROP INDEX IF EXISTS "user_short_id_uq";--> statement-breakpoint
ALTER TABLE "user" DROP COLUMN IF EXISTS "short_id";
