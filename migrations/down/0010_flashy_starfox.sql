DROP INDEX IF EXISTS "usage_event_dedup_key_uq";--> statement-breakpoint
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "dedup_key";
