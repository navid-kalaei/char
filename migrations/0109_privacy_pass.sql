CREATE TABLE "privacy_pass" (
	"user_id" text PRIMARY KEY NOT NULL,
	"period_start" bigint NOT NULL,
	"period_end" bigint NOT NULL,
	"auto_renew" boolean DEFAULT true NOT NULL,
	"price_micro" bigint NOT NULL,
	"ended_at" bigint,
	"ended_reason" text,
	"warned_period_end" bigint,
	"grace_started_period_end" bigint,
	"grace_ending_period_end" bigint,
	"lapsed_period_end" bigint,
	"last_attempt_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "privacy_pass_ended_reason_chk" CHECK (ended_reason IS NULL OR ended_reason IN ('clawback','admin'))
);
--> statement-breakpoint
ALTER TABLE "wallet_ledger" DROP CONSTRAINT "wallet_ledger_spend_category_chk";--> statement-breakpoint
CREATE INDEX "privacy_pass_due_idx" ON "privacy_pass" USING btree ("period_end") WHERE ended_at IS NULL AND auto_renew AND lapsed_period_end IS DISTINCT FROM period_end;--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_spend_category_chk" CHECK ((spend_category IS NULL) OR spend_category IN ('chat','images','studio_chat','studio_images','character','privacy_pass'));