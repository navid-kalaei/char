-- `chat.lineage_id` becomes NOT NULL.
--
-- It was nullable only for pre-lineage rows: every creation path today
-- (`getOrCreateActiveChat`, `startNewChat`, `createImportedChat`,
-- `createForkedChat`) takes a non-null `lineageId`, so nothing has produced a
-- null since lineages shipped. The nullability's only remaining effect was to
-- keep `getCharacter`'s tolerant "fall back to the pinned cardId" branch alive,
-- which made the character store polymorphic in its own way (§10 A2 / F7).
--
-- On a fresh database the two data statements are no-ops. On a long-lived dev
-- database they do, in this order:
--   1. BACKFILL what is recoverable: a legacy chat whose pinned `character_id`
--      still matches a lineage's `current_card_id` gets that lineage.
--   2. DELETE what is not: a legacy chat whose character is gone entirely. Its
--      `chat_message` / `chat_memory_job` / `chat_memory_entity` /
--      `chat_scene_state` rows follow by CASCADE; its `published_chat` row is
--      removed explicitly because that column carries no FK by design
--      (community.ts:111 — tombstones must survive their source).

UPDATE "chat" c
   SET "lineage_id" = l."id"
  FROM "character_lineage" l
 WHERE c."lineage_id" IS NULL
   AND l."user_id" = c."user_id"
   AND l."current_card_id" = c."character_id";

DELETE FROM "published_chat"
 WHERE "source_chat_id" IN (SELECT "id" FROM "chat" WHERE "lineage_id" IS NULL);

DELETE FROM "chat" WHERE "lineage_id" IS NULL;

ALTER TABLE "chat" ALTER COLUMN "lineage_id" SET NOT NULL;
