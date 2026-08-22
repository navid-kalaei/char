ALTER TABLE "studio_session" DROP CONSTRAINT IF EXISTS "studio_session_last_image_fkey";--> statement-breakpoint
ALTER TABLE "studio_active" DROP CONSTRAINT IF EXISTS "studio_active_character_fkey";--> statement-breakpoint
ALTER TABLE "studio_active" DROP CONSTRAINT IF EXISTS "studio_active_session_fkey";--> statement-breakpoint
ALTER TABLE "comment" DROP CONSTRAINT IF EXISTS "comment_parent_fkey";--> statement-breakpoint
ALTER TABLE "promo_redemption" DROP CONSTRAINT IF EXISTS "promo_redemption_code_fkey";--> statement-breakpoint
ALTER TABLE "promo_redemption" DROP CONSTRAINT IF EXISTS "promo_redemption_campaign_fkey";--> statement-breakpoint
ALTER TABLE "character_remix" DROP CONSTRAINT IF EXISTS "character_remix_lineage_fkey";--> statement-breakpoint
ALTER TABLE "character_pointer" DROP CONSTRAINT IF EXISTS "character_pointer_card_fkey";--> statement-breakpoint
ALTER TABLE "character_lineage_history" DROP CONSTRAINT IF EXISTS "character_lineage_history_card_fkey";--> statement-breakpoint
ALTER TABLE "character_lineage_history" DROP CONSTRAINT IF EXISTS "character_lineage_history_lineage_fkey";--> statement-breakpoint
ALTER TABLE "character_lineage" DROP CONSTRAINT IF EXISTS "character_lineage_current_card_fkey";--> statement-breakpoint
ALTER TABLE "character_card_label" DROP CONSTRAINT IF EXISTS "character_card_label_card_fkey";--> statement-breakpoint
ALTER TABLE "character_card_label" DROP CONSTRAINT IF EXISTS "character_card_label_lineage_fkey";--> statement-breakpoint
ALTER TABLE "chat" DROP CONSTRAINT IF EXISTS "chat_card_fkey";
