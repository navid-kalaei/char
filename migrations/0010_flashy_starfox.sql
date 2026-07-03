ALTER TABLE "usage_event" ADD COLUMN "dedup_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_event_dedup_key_uq" ON "usage_event" USING btree ("dedup_key");