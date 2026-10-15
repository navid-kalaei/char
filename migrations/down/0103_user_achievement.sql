-- Down for 0103_user_achievement (the achievements table,
-- docs/features/celebrations.md §Achievements). Applied by `npm run db:rollback`
-- inside a transaction; idempotent. Drops every unlock — nothing else references
-- the table, and users re-unlock on their next action.
DROP TABLE IF EXISTS "user_achievement";
