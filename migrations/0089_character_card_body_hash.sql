-- Remix loophole (2026-09-15): the publish duplicate gate matched the exact
-- card_id, which a rename changes, so a remix could go public as a byte-identical
-- copy under a new name. body_hash is the card in its CANONICAL shape with the
-- name blanked, plus the avatar hash — computed in TS (characters.ts cardBodyHash)
-- at every card write and backfilled at boot for older rows
-- (lib/characters/body-hash-backfill.ts). It is the ONE "same character, any
-- name" predicate (published-catalog.ts cardPublishedElsewhere). Nullable: a
-- pre-0089 row is NULL until the backfill runs; the gate keeps the exact card_id
-- match as a floor so that window never lets an unchanged clone through.
ALTER TABLE "character_card" ADD COLUMN "body_hash" text;--> statement-breakpoint
CREATE INDEX "character_card_body_hash_idx" ON "character_card" USING btree ("body_hash");