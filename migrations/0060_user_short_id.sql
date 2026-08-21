-- API URL redesign, A2 + ui-url-inventory.md §15.10: the humane user ref, and the
-- last id format the platform still spelled as a raw uuid. It closes BOTH halves
-- at once — `/api/admin/users/<short>/billing` and the `/admin/users/<short>`
-- pages that call it — because shipping only one would rebuild the two-currency
-- split (S10) this redesign exists to kill, on the same three admin surfaces.
--
-- Hand-written for the same reason as 0001_user_stat_columns.sql and
-- 0024_user_handle.sql: `user` is Better-Auth-owned and excluded from
-- drizzle-kit's diff (`tablesFilter: ["!user", …]`), so `generate` never emits
-- these. Scaffolded with `drizzle-kit generate --custom`. The mirror in
-- src/db/schema/auth.ts is kept in sync by hand — test:schema-drift guards it.
-- Every statement is idempotent, so this is a no-op on a DB that already has it.
--
-- No uuid fallback: the cutover is hard (pre-launch, zero users), so there is no
-- stored deep link — Discord billing alerts, the moderation audit's `?admin=` —
-- that could still be carrying a uuid. §15.10's deferral reason is spent.

ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "short_id" text;--> statement-breakpoint
-- Backfill, then NOT NULL, then the unique index — the 0041 ordering. The
-- per-row DO loop rather than a scalar subquery because an uncorrelated VOLATILE
-- subquery may legally be evaluated ONCE per statement, giving every user the
-- same id. The index coming last is the collision story: a duplicate mint fails
-- index creation and rolls the whole (transactional) migration back.
--
-- The alphabet is duplicated from src/lib/short-id.ts on purpose — a migration is
-- frozen history and this copy must never drift with the code.
DO $$
DECLARE
  r RECORD;
  alphabet CONSTANT text := 'abcdefghijkmnpqrstuvwxyz23456789';
  candidate text; i int;
BEGIN
  FOR r IN SELECT id FROM "user" WHERE short_id IS NULL LOOP
    candidate := '';
    FOR i IN 1..12 LOOP
      candidate := candidate || substr(alphabet, 1 + floor(random() * 32)::int, 1);
    END LOOP;
    UPDATE "user" SET short_id = candidate WHERE id = r.id;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "user" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
-- Unqualified (not partial like user_handle_lower_idx): short_id is NOT NULL, so
-- there are no NULLs for a partial index to save space on.
CREATE UNIQUE INDEX IF NOT EXISTS "user_short_id_uq" ON "user" ("short_id");
