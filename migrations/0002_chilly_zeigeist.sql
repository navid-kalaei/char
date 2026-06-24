ALTER TABLE "wallet_reserve" ADD COLUMN "actual_cost_micro" bigint;--> statement-breakpoint
ALTER TABLE "wallet_reserve" ADD COLUMN "settle_meta" jsonb;--> statement-breakpoint
CREATE INDEX "wallet_reserve_unsettled_idx" ON "wallet_reserve" USING btree ("status","created_at") WHERE (settled_at IS NULL);