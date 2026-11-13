-- Down for 0108_private_chat_encryption (private chats, slice 2: encryption at
-- rest — docs/roadmap/engineering/private-encrypted-chats.md §5.1). Applied by
-- `npm run db:rollback` inside a transaction; idempotent. Dropping user_crypto
-- destroys every enrolled user's WRAPPED master key: their private chats become
-- permanently unreadable. Roll back only on a database with no enrolments.
ALTER TABLE "chat" DROP CONSTRAINT IF EXISTS "chat_private_wrapped_dek_ck";
DROP TABLE IF EXISTS "user_crypto";
