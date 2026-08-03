-- Humane short-id URL aliases for the private surfaces (community architecture
-- §7.1 extended inward): /chat, /characters, /personas, /lorebooks stop showing
-- UUIDs. The UUID PK stays the internal key everywhere; short_id is only the
-- address-bar alias, globally unique, resolved userId-scoped.
--
-- Three phases per table because the tables are non-empty: add nullable →
-- backfill → SET NOT NULL, then the unique indexes (which also makes the
-- backfill collision-safe: a duplicate mint — ~1e-11 at any realistic scale —
-- fails index creation and rolls the whole migration back; rerunning re-mints).
ALTER TABLE "chat" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "character_lineage" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "lorebook" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "persona" ADD COLUMN "short_id" text;--> statement-breakpoint
-- Backfill. The alphabet mirrors src/lib/short-id.ts (32 chars, no 0/O/1/l);
-- a migration is frozen history, so the copy here never drifts with the code.
-- A DO loop rather than `SET short_id = (subquery)`: an uncorrelated volatile
-- scalar subquery may legally be evaluated ONCE per statement, silently giving
-- every row the same id.
DO $$
DECLARE
  t text;
  r RECORD;
  alphabet CONSTANT text := 'abcdefghijkmnpqrstuvwxyz23456789';
  candidate text;
  i int;
BEGIN
  FOREACH t IN ARRAY ARRAY['chat','character_lineage','lorebook','persona'] LOOP
    FOR r IN EXECUTE format('SELECT id FROM %I WHERE short_id IS NULL', t) LOOP
      candidate := '';
      FOR i IN 1..12 LOOP
        candidate := candidate || substr(alphabet, 1 + floor(random() * 32)::int, 1);
      END LOOP;
      EXECUTE format('UPDATE %I SET short_id = $1 WHERE id = $2', t) USING candidate, r.id;
    END LOOP;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "chat" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "character_lineage" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "lorebook" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "persona" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_short_id_uq" ON "chat" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "character_lineage_short_id_uq" ON "character_lineage" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lorebook_short_id_uq" ON "lorebook" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "persona_short_id_uq" ON "persona" USING btree ("short_id");
