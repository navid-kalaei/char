-- Data backfill for the character-lineage identity layer (companion to 0004).
-- drizzle-kit generate emits DDL only; this DML is hand-authored and IDEMPOTENT:
-- it derives a DETERMINISTIC lineage id, md5(user_id || ':' || card_id), so every
-- step is self-consistent and re-running is a no-op. Re-keys only touch rows that
-- still map to a cardId (post-rekey values are lineageIds, which no longer match
-- character_lineage.current_card_id), so the UPDATEs are naturally idempotent.

-- 1. One lineage per existing ownership pointer (current snapshot = its cardId).
INSERT INTO "character_lineage" ("id", "user_id", "current_card_id", "source", "tags_override", "added_at")
SELECT md5("user_id" || ':' || "card_id"), "user_id", "card_id", "source", "tags_override", "added_at"
FROM "character_pointer"
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint

-- 2. One history row per lineage (seq 0) — the start of the snapshot chain.
INSERT INTO "character_lineage_history" ("lineage_id", "card_id", "seq", "at")
SELECT md5("user_id" || ':' || "card_id"), "card_id", 0, "added_at"
FROM "character_pointer"
ON CONFLICT ("lineage_id", "seq") DO NOTHING;
--> statement-breakpoint

-- 3. Re-key side tables from cardId -> lineageId (values only; column names kept).
--    Each maps via the row's owner + the lineage whose current snapshot is that cardId.
UPDATE "chat_active" "ca"
SET "character_id" = "cl"."id"
FROM "character_lineage" "cl"
WHERE "cl"."user_id" = "ca"."user_id" AND "cl"."current_card_id" = "ca"."character_id";
--> statement-breakpoint

UPDATE "character_archive" "a"
SET "item_id" = "cl"."id"
FROM "character_lineage" "cl"
WHERE "cl"."user_id" = "a"."user_id" AND "cl"."current_card_id" = "a"."item_id";
--> statement-breakpoint

UPDATE "character_imported" "i"
SET "item_id" = "cl"."id"
FROM "character_lineage" "cl"
WHERE "cl"."user_id" = "i"."user_id" AND "cl"."current_card_id" = "i"."item_id";
--> statement-breakpoint

UPDATE "lorebook_character" "lc"
SET "character_id" = "cl"."id"
FROM "lorebook" "lb", "character_lineage" "cl"
WHERE "lc"."lorebook_id" = "lb"."id"
  AND "cl"."user_id" = "lb"."user_id"
  AND "cl"."current_card_id" = "lc"."character_id";
--> statement-breakpoint

UPDATE "published_character" "pc"
SET "source_character_id" = "cl"."id"
FROM "character_lineage" "cl"
WHERE "cl"."user_id" = "pc"."source_user_id"
  AND "cl"."current_card_id" = "pc"."source_character_id";
--> statement-breakpoint

-- 4. chat.lineage_id, best-effort: the lineage whose current snapshot is the
--    chat's pinned cardId. NULL when the owner no longer has the character.
UPDATE "chat" "c"
SET "lineage_id" = "cl"."id"
FROM "character_lineage" "cl"
WHERE "cl"."user_id" = "c"."user_id"
  AND "cl"."current_card_id" = "c"."character_id"
  AND "c"."lineage_id" IS NULL;