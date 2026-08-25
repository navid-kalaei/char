ALTER TABLE "usage_event" ADD COLUMN "metered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD COLUMN "spend_category" text;--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_spend_category_chk" CHECK ((spend_category IS NULL) OR spend_category IN ('chat','images','studio_chat','studio_images','character'));