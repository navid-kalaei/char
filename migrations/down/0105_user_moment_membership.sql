-- Down for 0105_user_moment_membership (the cached "already in the Discord"
-- answer, docs/features/celebrations.md §Server-owned moments). Applied by
-- `npm run db:rollback` inside a transaction; idempotent. Drops only the two
-- cache columns — on re-apply every Discord-linked user is re-read once.
ALTER TABLE "user_moment" DROP COLUMN IF EXISTS "member_checked_at";
ALTER TABLE "user_moment" DROP COLUMN IF EXISTS "is_member";
