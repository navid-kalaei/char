ALTER TABLE "promo_campaign" DROP CONSTRAINT "promo_campaign_kind_chk";--> statement-breakpoint
ALTER TABLE "studio_session" ADD COLUMN "last_selected_image_id" text;--> statement-breakpoint
ALTER TABLE "studio_session" ADD COLUMN "opener_text" text;--> statement-breakpoint
ALTER TABLE "promo_campaign" ADD CONSTRAINT "promo_campaign_kind_chk" CHECK (kind IN ('redemption_code','topup_bonus','studio_first_free'));