-- Down for 0005_lineage_backfill. Runs BEFORE 0004's down (which drops the
-- lineage tables), so the character_lineage table is still present to reverse the
-- re-keys. Reverse maps lineageId -> current_card_id. Applied inside a
-- transaction and re-runnable (running it twice yields the same result), but NOT
-- a round-trip-exact inverse once edits/reverts have happened: it writes the
-- CURRENT snapshot, which after an edit differs from the cardId these columns
-- held pre-migration. Exact only for a fresh backfill (no edits yet); best-effort
-- afterwards.
UPDATE "chat" SET "lineage_id" = NULL;
--> statement-breakpoint
UPDATE "chat_active" "ca"
SET "character_id" = "cl"."current_card_id"
FROM "character_lineage" "cl" WHERE "cl"."id" = "ca"."character_id";
--> statement-breakpoint
UPDATE "character_archive" "a"
SET "item_id" = "cl"."current_card_id"
FROM "character_lineage" "cl" WHERE "cl"."id" = "a"."item_id";
--> statement-breakpoint
UPDATE "character_imported" "i"
SET "item_id" = "cl"."current_card_id"
FROM "character_lineage" "cl" WHERE "cl"."id" = "i"."item_id";
--> statement-breakpoint
UPDATE "lorebook_character" "lc"
SET "character_id" = "cl"."current_card_id"
FROM "character_lineage" "cl" WHERE "cl"."id" = "lc"."character_id";
--> statement-breakpoint
UPDATE "published_character" "pc"
SET "source_character_id" = "cl"."current_card_id"
FROM "character_lineage" "cl" WHERE "cl"."id" = "pc"."source_character_id";
--> statement-breakpoint
DELETE FROM "character_lineage_history";
--> statement-breakpoint
DELETE FROM "character_lineage";
