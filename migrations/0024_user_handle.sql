-- Community layer, slice 1a — permanent public identity on the Better-Auth `user`
-- table (docs/roadmap/community/architecture.md §2). Hand-written for the same
-- reason as 0001_user_stat_columns.sql: `user` is Better-Auth-owned and excluded
-- from drizzle-kit's diff, so drizzle-kit generate never emits these (scaffolded
-- with `drizzle-kit generate --custom`). Kept in sync by hand in the
-- src/db/schema/auth.ts type mirror — test:schema-drift guards that.
-- Every statement is idempotent so it's a no-op on a DB that already has them.

-- The permanent @handle. NULL = not chosen yet (the /onboarding gate collects it).
-- Immutability is enforced above the DB: exactly one writer, whose UPDATE carries
-- `WHERE handle IS NULL` (src/lib/community/handles.ts), and the column is
-- declared `input: false` in Better Auth so no client write path exists at all.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "handle" text;--> statement-breakpoint
-- Case-insensitive uniqueness: @Yuki and @yuki are the same identity. This index
-- IS the uniqueness story (user choice + DB constraint, nothing else) — a losing
-- claim surfaces as a 23505 that the route maps to "taken".
--
-- PARTIAL on purpose. Most users are pre-claim, and a plain btree indexes NULLs
-- too, so the unqualified version carried one entry per user: measured 4768 kB vs
-- 1248 kB at 200k rows / 20% claimed. Nothing is given up — a unique index never
-- treats two NULLs as equal, so multi-NULL was always allowed — and the planner
-- still picks it for a bare `lower(handle) = ANY(…)` with no explicit
-- `handle IS NOT NULL` (lower() is strict, so Postgres proves the predicate).
-- Both facts verified with EXPLAIN ANALYZE + a duplicate-insert test.
CREATE UNIQUE INDEX IF NOT EXISTS "user_handle_lower_idx"
  ON "user" (lower("handle")) WHERE "handle" IS NOT NULL;--> statement-breakpoint
-- Profile bio + one optional link. DORMANT in this slice by design: the bio UI
-- (edit + public render + report) ships in slice 3 together with the report
-- plumbing, so a public bio can never exist before it is reportable (§2).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "bio" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "bio_link" text;
