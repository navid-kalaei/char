-- Down for 0024_user_handle (community identity columns on the `user` table).
-- Applied by `npm run db:rollback` inside a transaction; idempotent. Rolling this
-- back DISCARDS every claimed handle — and handles are permanent-by-design, so a
-- re-apply hands out a blank slate. Restore from a backup instead if handles are live.
DROP INDEX IF EXISTS "user_handle_lower_idx";
ALTER TABLE "user" DROP COLUMN IF EXISTS "bio_link";
ALTER TABLE "user" DROP COLUMN IF EXISTS "bio";
ALTER TABLE "user" DROP COLUMN IF EXISTS "handle";
