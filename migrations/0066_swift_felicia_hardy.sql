-- Referential integrity, batch 2: the character-card graph, the studio pointer
-- table, promo provenance, and the comment thread's self-reference.
--
-- Rationale for the card side specifically: `character_card` rows are immutable,
-- content-addressed and SHARED across users, and NOTHING deletes them — the
-- "later GC sweep reclaims true orphans" that character-store.ts promises was
-- never built. So these constraints cost nothing today and are exactly what
-- makes that sweep safe to write: it will fail loudly on a card someone still
-- pins instead of silently emptying their character or changing what a
-- conversation composed against.
--
-- What is deliberately NOT linked, so nobody "completes" it later: every
-- `published_*` back-reference (the catalog is designed to outlive its
-- publisher), every polymorphic `target_id` (that is what community/targets.ts
-- resolves), `usage_event`'s soft analytics keys, and anything pointing at the
-- Better-Auth-owned `user` table.

-- Orphan cleanup. Every row below is unreachable garbage: its parent does not
-- exist, so nothing in the product can render or resolve it. Ordered
-- parent-first so each delete shrinks the next.
--
-- History rows whose lineage is gone. `deleteLineage` removes these by hand, so
-- these leaked from every path that did not go through it.
DELETE FROM "character_lineage_history" h
 WHERE NOT EXISTS (SELECT 1 FROM "character_lineage" l WHERE l."id" = h."lineage_id");--> statement-breakpoint
DELETE FROM "character_card_label" x
 WHERE NOT EXISTS (SELECT 1 FROM "character_lineage" l WHERE l."id" = x."lineage_id");--> statement-breakpoint
-- Rows naming a card that was never written. A pointer to a missing card is an
-- entitlement to nothing; a history/label row for one describes nothing.
DELETE FROM "character_pointer" x
 WHERE NOT EXISTS (SELECT 1 FROM "character_card" k WHERE k."card_id" = x."card_id");--> statement-breakpoint
DELETE FROM "character_lineage_history" x
 WHERE NOT EXISTS (SELECT 1 FROM "character_card" k WHERE k."card_id" = x."card_id");--> statement-breakpoint
DELETE FROM "character_card_label" x
 WHERE NOT EXISTS (SELECT 1 FROM "character_card" k WHERE k."card_id" = x."card_id");--> statement-breakpoint
-- Studio pointer rows whose session or character is gone (same shape as the
-- seven dangling `chat_active` rows 0065 cleaned).
DELETE FROM "studio_active" a
 WHERE NOT EXISTS (SELECT 1 FROM "studio_session" s WHERE s."id" = a."session_id")
    OR NOT EXISTS (SELECT 1 FROM "character_lineage" l WHERE l."id" = a."character_lineage_id");--> statement-breakpoint
ALTER TABLE "chat" ADD CONSTRAINT "chat_card_fkey" FOREIGN KEY ("character_id") REFERENCES "public"."character_card"("card_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_card_label" ADD CONSTRAINT "character_card_label_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_card_label" ADD CONSTRAINT "character_card_label_card_fkey" FOREIGN KEY ("card_id") REFERENCES "public"."character_card"("card_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_lineage" ADD CONSTRAINT "character_lineage_current_card_fkey" FOREIGN KEY ("current_card_id") REFERENCES "public"."character_card"("card_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_lineage_history" ADD CONSTRAINT "character_lineage_history_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_lineage_history" ADD CONSTRAINT "character_lineage_history_card_fkey" FOREIGN KEY ("card_id") REFERENCES "public"."character_card"("card_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_pointer" ADD CONSTRAINT "character_pointer_card_fkey" FOREIGN KEY ("card_id") REFERENCES "public"."character_card"("card_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_remix" ADD CONSTRAINT "character_remix_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_redemption" ADD CONSTRAINT "promo_redemption_campaign_fkey" FOREIGN KEY ("campaign_id") REFERENCES "public"."promo_campaign"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promo_redemption" ADD CONSTRAINT "promo_redemption_code_fkey" FOREIGN KEY ("code_id") REFERENCES "public"."promo_code"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_parent_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_active" ADD CONSTRAINT "studio_active_session_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."studio_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_active" ADD CONSTRAINT "studio_active_character_fkey" FOREIGN KEY ("character_lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_session" ADD CONSTRAINT "studio_session_last_image_fkey" FOREIGN KEY ("last_selected_image_id") REFERENCES "public"."generated_image"("id") ON DELETE set null ON UPDATE no action;