DROP INDEX IF EXISTS "comment_user_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "payment_topup_user_idx";--> statement-breakpoint
ALTER TABLE "promo_code" DROP CONSTRAINT IF EXISTS "promo_code_campaign_fkey";--> statement-breakpoint
ALTER TABLE "lorebook_character" DROP CONSTRAINT IF EXISTS "lorebook_character_character_fkey";--> statement-breakpoint
ALTER TABLE "chat_active" DROP CONSTRAINT IF EXISTS "chat_active_character_fkey";--> statement-breakpoint
ALTER TABLE "chat_active" DROP CONSTRAINT IF EXISTS "chat_active_chat_fkey";--> statement-breakpoint
ALTER TABLE "chat" DROP CONSTRAINT IF EXISTS "chat_lineage_fkey";--> statement-breakpoint
ALTER TABLE "character_lineage" DROP COLUMN "deleted_at";
