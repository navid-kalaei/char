-- The seventh humane short-id column (§10 A2): `llm_task_run` is the last table
-- whose row ref crossed to a client as a raw uuid — the wand hands `runId` back
-- in the `PATCH /api/tasks/generations` body. Same three phases as 0041 because
-- the table is non-empty: add nullable → backfill → SET NOT NULL, with the
-- unique index LAST so a duplicate mint (~1e-11) fails index creation and rolls
-- the whole migration back rather than landing a collision.
ALTER TABLE "llm_task_run" ADD COLUMN "short_id" text;--> statement-breakpoint
-- The alphabet mirrors src/lib/short-id.ts (32 chars, no 0/O/1/l); a migration
-- is frozen history, so this copy never drifts with the code. A DO loop rather
-- than `SET short_id = (subquery)`: an uncorrelated volatile scalar subquery may
-- legally be evaluated ONCE per statement, giving every row the same id.
DO $$
DECLARE
  r RECORD;
  alphabet CONSTANT text := 'abcdefghijkmnpqrstuvwxyz23456789';
  candidate text;
  i int;
BEGIN
  FOR r IN SELECT id FROM llm_task_run WHERE short_id IS NULL LOOP
    candidate := '';
    FOR i IN 1..12 LOOP
      candidate := candidate || substr(alphabet, 1 + floor(random() * 32)::int, 1);
    END LOOP;
    UPDATE llm_task_run SET short_id = candidate WHERE id = r.id;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "llm_task_run" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_task_run_short_id_uq" ON "llm_task_run" USING btree ("short_id");
