-- Down for 0104_user_moment (the server-owned moments table,
-- docs/features/celebrations.md §Server-owned moments). Applied by
-- `npm run db:rollback` inside a transaction; idempotent. Drops every ask's
-- show/dismiss memory — nothing else references the table; on re-apply every
-- eligible user may see the Discord ask once more (non-blocking, post-value).
DROP TABLE IF EXISTS "user_moment";
