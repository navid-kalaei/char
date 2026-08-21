ALTER TABLE "usage_event" ADD COLUMN "card_id" text;--> statement-breakpoint
-- Backfill from the chat's CURRENT pin. 0062 repointed `character_id` from the
-- pinned cardId to the lineage, which emptied the Discover usage fan-in
-- (published_character_version.card_id = usage_event.character_id matched
-- nothing). This restores the snapshot key in its own column so the two live
-- side by side. Approximate on purpose: it recovers the chat's pin TODAY, not
-- the pin at event time — pre-launch, and a ranking is a count, not a ledger.
UPDATE "usage_event" ue
   SET "card_id" = c."character_id"
  FROM "chat" c
 WHERE ue."chat_id" = c."id"
   AND ue."card_id" IS NULL;
