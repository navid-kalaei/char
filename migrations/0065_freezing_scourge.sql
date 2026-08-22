-- The `?keep=chats` tombstone, and the referential integrity it unblocks.
--
-- `DELETE /api/characters/[id]?keep=chats` promises to keep a character's
-- conversations. It could not: a chat is addressed `/chats/<characterRef>/…`
-- and that page resolves the character segment, so hard-deleting the lineage
-- left every kept chat unopenable. Keeping the row as a tombstone makes the
-- promise real — and it leaves exactly ONE way a lineage disappears (the delete
-- that takes its chats with it), which is what finally lets `chat.lineage_id`
-- carry a foreign key.
ALTER TABLE "character_lineage" ADD COLUMN "deleted_at" bigint;
--> statement-breakpoint
-- Orphans first: none of the constraints below can be enforced while dangling
-- rows exist, and every one of these leaked because there was no FK to stop it.
--
-- `chat_active` rows whose chat is gone (0061 deleted lineage-less chats and
-- nothing cleaned the pointer), or whose character is gone.
DELETE FROM "chat_active" a
 WHERE NOT EXISTS (SELECT 1 FROM "chat" c WHERE c."id" = a."chat_id")
    OR NOT EXISTS (SELECT 1 FROM "character_lineage" l WHERE l."id" = a."character_id");--> statement-breakpoint
-- NOTE: lineages whose `current_card_id` names a missing card are deliberately
-- LEFT ALONE. None of the constraints below involve `character_card`, so
-- deleting them would be a data loss this migration does not need — and the
-- card GC sweep means a live character could transiently look like one.--> statement-breakpoint
-- Junction rows whose character is gone: only the BOOK end was ever FK'd, so
-- deleting a character leaked these on every delete.
DELETE FROM "lorebook_character" j
 WHERE NOT EXISTS (SELECT 1 FROM "character_lineage" l WHERE l."id" = j."character_id");--> statement-breakpoint
-- Chats whose lineage is already gone — the `?keep=chats` casualties. They
-- cannot be rescued (no character segment resolves for them, so no URL reaches
-- them); from here on the tombstone is what keeps kept chats addressable.
DELETE FROM "chat" c
 WHERE NOT EXISTS (SELECT 1 FROM "character_lineage" l WHERE l."id" = c."lineage_id");
--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_active" ADD CONSTRAINT "chat_active_chat_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_active" ADD CONSTRAINT "chat_active_character_fkey" FOREIGN KEY ("character_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lorebook_character" ADD CONSTRAINT "lorebook_character_character_fkey" FOREIGN KEY ("character_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_code" ADD CONSTRAINT "promo_code_campaign_fkey" FOREIGN KEY ("campaign_id") REFERENCES "public"."promo_campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_topup_user_idx" ON "payment_topup" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "comment_user_idx" ON "comment" USING btree ("user_id");