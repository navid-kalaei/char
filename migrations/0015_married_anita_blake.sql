CREATE TABLE "chat_memory_job" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint NOT NULL,
	"last_error" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
DROP INDEX IF EXISTS "chat_rate_hit_user_created_idx";--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "source_hash" text;--> statement-breakpoint
ALTER TABLE "chat_rate_hit" ADD COLUMN "bucket" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_memory_job" ADD CONSTRAINT "chat_memory_job_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_memory_job_lease_idx" ON "chat_memory_job" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "chat_memory_job_user_idx" ON "chat_memory_job" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_memory_job_live_key" ON "chat_memory_job" USING btree ("chat_id","kind") WHERE "chat_memory_job"."status" IN ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "chat_user_source_hash_key" ON "chat" USING btree ("user_id","source_hash") WHERE "chat"."source_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "chat_rate_hit_bucket_user_created_idx" ON "chat_rate_hit" USING btree ("bucket","user_id","created_at" DESC NULLS FIRST);