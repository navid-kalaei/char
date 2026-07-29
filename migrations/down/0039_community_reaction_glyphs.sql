-- Inverse of 0039_community_reaction_glyphs.sql: put the pre-hi-fi emoji set
-- back, mapping the glyphs the same way in reverse (still 1:1, still no PK
-- collision). '★' (fav) has no pre-hi-fi counterpart — those rows are DELETED,
-- because there is no old value they could legally hold under the restored
-- CHECK. That loses only reactions filed with the new glyph while it existed.
DELETE FROM "reaction" WHERE "emoji" = '★';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '❤️' WHERE "emoji" = '♥';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '🔥' WHERE "emoji" = '✦';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '😂' WHERE "emoji" = '✧';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '😭' WHERE "emoji" = '☾';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '😳' WHERE "emoji" = '✿';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '👀' WHERE "emoji" = '♪';--> statement-breakpoint
ALTER TABLE "reaction" DROP CONSTRAINT IF EXISTS "reaction_emoji";--> statement-breakpoint
ALTER TABLE "reaction" ADD CONSTRAINT "reaction_emoji" CHECK (emoji IN ('❤️', '🔥', '😂', '😭', '😳', '👀'));
