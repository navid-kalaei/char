-- Down for 0001_user_stat_columns (app-owned stat columns on the `user` table).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
DROP INDEX IF EXISTS "user_tokensTotal_idx";
DROP INDEX IF EXISTS "user_messageCount_idx";
DROP INDEX IF EXISTS "user_chatCount_idx";
DROP INDEX IF EXISTS "user_lastActiveAt_idx";
ALTER TABLE "user" DROP COLUMN IF EXISTS "tokensReceived";
ALTER TABLE "user" DROP COLUMN IF EXISTS "tokensSent";
ALTER TABLE "user" DROP COLUMN IF EXISTS "messageCount";
ALTER TABLE "user" DROP COLUMN IF EXISTS "chatCount";
ALTER TABLE "user" DROP COLUMN IF EXISTS "lastActiveAt";
