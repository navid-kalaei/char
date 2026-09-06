CREATE TABLE "host_quarantine" (
	"id" uuid PRIMARY KEY NOT NULL,
	"model_id" text NOT NULL,
	"backend_model" text NOT NULL,
	"host_slug" text NOT NULL,
	"reason" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	"released_by_user_id" text
);
--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "served_host" text;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "finish_reason" text;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "attempts" integer;--> statement-breakpoint
CREATE INDEX "host_quarantine_backend_idx" ON "host_quarantine" USING btree ("model_id","backend_model");