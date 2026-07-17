CREATE TABLE "llm_prompt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task" text NOT NULL,
	"variant" text DEFAULT 'default' NOT NULL,
	"version" integer NOT NULL,
	"template" text NOT NULL,
	"model" text NOT NULL,
	"fallback_models" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"notes" text,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "llm_task_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"task" text NOT NULL,
	"prompt_id" uuid NOT NULL,
	"model" text NOT NULL,
	"group_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"input" text NOT NULL,
	"output" text,
	"cost_micro" bigint,
	"duration_ms" integer,
	"outcome" text,
	"final_text" text,
	"outcome_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_task_run_outcome_chk" CHECK (outcome IS NULL OR outcome IN ('accepted','regenerated','edited','rejected'))
);
--> statement-breakpoint
ALTER TABLE "llm_task_run" ADD CONSTRAINT "llm_task_run_prompt_id_llm_prompt_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."llm_prompt"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_prompt_task_version_uq" ON "llm_prompt" USING btree ("task","version");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_prompt_active_uq" ON "llm_prompt" USING btree ("task","variant") WHERE active;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_task_run_group_attempt_uq" ON "llm_task_run" USING btree ("group_id","attempt");--> statement-breakpoint
CREATE INDEX "llm_task_run_user_idx" ON "llm_task_run" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "llm_task_run_task_prompt_idx" ON "llm_task_run" USING btree ("task","prompt_id");--> statement-breakpoint
CREATE INDEX "llm_task_run_created_idx" ON "llm_task_run" USING btree ("created_at");