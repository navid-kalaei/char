-- Re-pin the reaction palette from the hi-fi placeholder glyphs to familiar
-- emotion emoji (GENERAL_REACTIONS / NEGATIVE_REACTIONS, lib/community/types.ts).
-- The CHECK is generated from those lists and now also carries a TARGET rule:
-- the negatives (😡 🤬) are only valid on story messages (chat_message), so a
-- hostile reaction on a character, persona or image is refused by the database,
-- not just the API.
--
-- No mapping: none of the old glyphs (♥ ✧ ★ ✿ ♪ ☾ ✦) has a meaning-preserving
-- counterpart, and the platform has no customers yet, so every existing row is
-- dropped (owner decision 2026-09-27). The DELETE must run BEFORE the new
-- constraint — ADD CONSTRAINT validates existing rows and would fail boot.
DELETE FROM "reaction";--> statement-breakpoint
ALTER TABLE "reaction" DROP CONSTRAINT "reaction_emoji";--> statement-breakpoint
ALTER TABLE "reaction" ADD CONSTRAINT "reaction_emoji" CHECK (emoji IN ('❤️', '😂', '😮', '😢', '😶') OR (target_kind = 'chat_message' AND emoji IN ('😡', '🤬')));
