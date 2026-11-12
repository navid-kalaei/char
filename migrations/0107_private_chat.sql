ALTER TABLE "chat" ADD COLUMN "private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "wrapped_dek" text;--> statement-breakpoint
CREATE INDEX "chat_user_private_idx" ON "chat" USING btree ("user_id") WHERE "chat"."private";