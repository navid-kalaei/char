-- Re-pin the closed reaction palette to the hi-fi design pack's 7-glyph set
-- (REACTION_EMOJI, lib/community/types.ts). The CHECK is generated from that
-- union, so the rows have to be mapped BEFORE the new constraint is added —
-- otherwise ADD CONSTRAINT validates existing rows and the migration (and with
-- it, boot) fails.
--
-- The map is 1:1 and injective, so no two old glyphs land on the same new one
-- and no PK (target_kind, target_id, emoji, user_id) can collide. Counts and
-- who-reacted-with-what are preserved; '★' (fav) is new and starts empty.
--
--   ❤️  like     → ♥ like
--   🔥  hype     → ✦ glow
--   😂  funny    → ✧ kira
--   😭  feels    → ☾ comfy
--   😳  fluster  → ✿ uwu
--   👀  watching → ♪ vibe
UPDATE "reaction" SET "emoji" = '♥' WHERE "emoji" = '❤️';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '✦' WHERE "emoji" = '🔥';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '✧' WHERE "emoji" = '😂';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '☾' WHERE "emoji" = '😭';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '✿' WHERE "emoji" = '😳';--> statement-breakpoint
UPDATE "reaction" SET "emoji" = '♪' WHERE "emoji" = '👀';--> statement-breakpoint
ALTER TABLE "reaction" DROP CONSTRAINT "reaction_emoji";--> statement-breakpoint
ALTER TABLE "reaction" ADD CONSTRAINT "reaction_emoji" CHECK (emoji IN ('♥', '✧', '★', '✿', '♪', '☾', '✦'));
