ALTER TABLE "wallet_ledger" DROP CONSTRAINT "wallet_ledger_spend_category_chk";--> statement-breakpoint
ALTER TABLE "wallet_ledger" DROP COLUMN "spend_category";--> statement-breakpoint
ALTER TABLE "usage_event" DROP COLUMN "metered";
