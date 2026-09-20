ALTER TABLE "published_chat" DROP CONSTRAINT IF EXISTS "published_chat_persona_pair";
ALTER TABLE "published_chat" DROP COLUMN IF EXISTS "speaker_name";
-- Pinless rows cannot be re-pinned; drop them before restoring NOT NULL.
DELETE FROM "published_chat" WHERE "persona_public_id" IS NULL;
ALTER TABLE "published_chat" ALTER COLUMN "persona_public_id" SET NOT NULL;
ALTER TABLE "published_chat" ALTER COLUMN "persona_version_seq" SET NOT NULL;
