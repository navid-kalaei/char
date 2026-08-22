-- Inverse of 0062: repoint `usage_event.character_id` back to the pinned
-- snapshot cardId the chat carries.
--
-- Rows this migration NULLed (chat deleted) cannot be restored — the cardId
-- lived only in the chat row that is gone. They stay NULL, which is what the
-- previous code already tolerated for chat-less usage rows.
UPDATE "usage_event" u
   SET "character_id" = c."character_id"
  FROM "chat" c
 WHERE u."chat_id" = c."id"
   AND u."character_id" IS NOT NULL;
