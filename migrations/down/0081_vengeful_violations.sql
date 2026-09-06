DROP INDEX IF EXISTS "host_quarantine_backend_idx";--> statement-breakpoint
DROP TABLE IF EXISTS "host_quarantine";--> statement-breakpoint
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "attempts";--> statement-breakpoint
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "finish_reason";--> statement-breakpoint
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "served_host";
