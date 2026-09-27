ALTER TABLE "reaction" DROP CONSTRAINT IF EXISTS "reaction_emoji";
-- The emotion emoji have no place in the old palette; drop them before restoring it.
DELETE FROM "reaction" WHERE "emoji" NOT IN ('♥', '✧', '★', '✿', '♪', '☾', '✦');
ALTER TABLE "reaction" ADD CONSTRAINT "reaction_emoji" CHECK (emoji IN ('♥', '✧', '★', '✿', '♪', '☾', '✦'));
