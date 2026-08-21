-- API URL redesign, A2 (url-inventory.md §10): the uuid API currency is retired,
-- so every table whose rows appear in a client-visible API path needs the humane
-- short id the private page tables already carry. Six tables join the seven that
-- had one since 0041/0044/0048/0058.
--
-- Shape copied from 0041_cuddly_the_fallen.sql, and both of its rationales still
-- apply verbatim:
--
--   • The per-row DO loop, not `SET short_id = (subquery)`. An uncorrelated
--     VOLATILE scalar subquery may legally be evaluated ONCE per statement, which
--     would silently give every row in a table the same id.
--   • The unique index is created AFTER the backfill. A duplicate mint therefore
--     fails index creation and rolls the whole migration back (DDL is
--     transactional); re-running re-mints. That ordering IS the collision story.
--
-- The alphabet is duplicated from src/lib/short-id.ts on purpose: a migration is
-- frozen history, so this copy must never drift with the code.

ALTER TABLE "chat_memory_entity" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "creator_suggestion" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "lorebook_entry" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "generated_image" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "short_id" text;--> statement-breakpoint
ALTER TABLE "studio_turn" ADD COLUMN "short_id" text;--> statement-breakpoint
DO $$
DECLARE
  t text; r RECORD;
  alphabet CONSTANT text := 'abcdefghijkmnpqrstuvwxyz23456789';
  candidate text; i int;
BEGIN
  FOREACH t IN ARRAY ARRAY['chat_memory_entity','creator_suggestion','lorebook_entry','generated_image','comment','studio_turn'] LOOP
    FOR r IN EXECUTE format('SELECT id FROM %I WHERE short_id IS NULL', t) LOOP
      candidate := '';
      FOR i IN 1..12 LOOP
        candidate := candidate || substr(alphabet, 1 + floor(random() * 32)::int, 1);
      END LOOP;
      EXECUTE format('UPDATE %I SET short_id = $1 WHERE id = $2', t) USING candidate, r.id;
    END LOOP;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "chat_memory_entity" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "creator_suggestion" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "lorebook_entry" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "generated_image" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "comment" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "studio_turn" ALTER COLUMN "short_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_memory_entity_short_id_uq" ON "chat_memory_entity" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_suggestion_short_id_uq" ON "creator_suggestion" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lorebook_entry_short_id_uq" ON "lorebook_entry" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generated_image_short_id_uq" ON "generated_image" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comment_short_id_uq" ON "comment" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_turn_short_id_uq" ON "studio_turn" USING btree ("short_id");
