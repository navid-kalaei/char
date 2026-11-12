-- Down for 0107_private_chat (private/zero-access chats, slice 1:
-- docs/roadmap/engineering/private-encrypted-chats.md §5.1). Applied by
-- `npm run db:rollback` inside a transaction; idempotent. Dropping `private`
-- turns every private chat back into an ordinary one — its sinks (memory,
-- traces, admin viewer) come back on — so roll this back only on a database
-- that holds no private chats.
DROP INDEX IF EXISTS "chat_user_private_idx";
ALTER TABLE "chat" DROP COLUMN IF EXISTS "wrapped_dek";
ALTER TABLE "chat" DROP COLUMN IF EXISTS "private";
