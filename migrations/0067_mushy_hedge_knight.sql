CREATE TABLE "llm_prompt_test_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task" text NOT NULL,
	"template_sha256" text NOT NULL,
	"model" text NOT NULL,
	"variables" jsonb NOT NULL,
	"output" text,
	"passed" boolean DEFAULT false NOT NULL,
	"failure_detail" text,
	"cost_micro" bigint,
	"duration_ms" integer,
	"provider" text,
	"served_model" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "llm_task_run" ADD COLUMN "variables" jsonb;--> statement-breakpoint
CREATE INDEX "llm_prompt_test_run_gate_idx" ON "llm_prompt_test_run" USING btree ("task","template_sha256","model");--> statement-breakpoint
CREATE INDEX "llm_prompt_test_run_created_idx" ON "llm_prompt_test_run" USING btree ("created_at");