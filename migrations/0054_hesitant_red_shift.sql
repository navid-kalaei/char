ALTER TABLE "usage_event" ADD COLUMN "task" text;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "served_model" text;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "served_credential" text;