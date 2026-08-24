CREATE TABLE "llm_flow_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flow" text NOT NULL,
	"inputs" jsonb NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"arms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failure" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "llm_flow_run_creator_idx" ON "llm_flow_run" USING btree ("created_by","created_at");