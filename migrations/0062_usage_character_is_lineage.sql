-- `usage_event.character_id` becomes the character IDENTITY (lineage id).
--
-- It held the PINNED snapshot cardId, documented as "keeping analytics
-- snapshot-grained". Nothing could consume that grain: every reader joins the
-- column against a LINEAGE — the usage page's name map keys on `Character.id`,
-- and `?character=<ref>` resolves a short ref to `character_lineage.id`
-- (`usage-log.ts`). A cardId matched neither, so character names rendered as
-- raw ids (the read sites `?? id` the miss) and the filter silently returned
-- zero rows rather than erroring.
--
-- The writer is fixed in `prepare-chat-turn.ts`; this repoints the rows already
-- written. The chat still records which snapshot a turn composed against, in
-- `chat.character_id`, so nothing is lost by the change.
--
-- No-op on a fresh database.

UPDATE "usage_event" u
   SET "character_id" = c."lineage_id"
  FROM "chat" c
 WHERE u."chat_id" = c."id"
   AND u."character_id" IS NOT NULL;

-- Rows whose chat is gone cannot be repointed and would otherwise keep a
-- cardId that no join can match. NULL is the honest value: the turn's spend and
-- its denormalized `character_name` are still there, only the join key is not.
UPDATE "usage_event" u
   SET "character_id" = NULL
 WHERE u."character_id" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "chat" c WHERE c."id" = u."chat_id");
