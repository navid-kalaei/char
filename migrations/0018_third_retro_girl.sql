CREATE TABLE "llm_prompt_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" text NOT NULL,
	"action" text NOT NULL,
	"task" text NOT NULL,
	"prompt_id" uuid,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_prompt_audit_action_chk" CHECK (action IN ('activate','rollback','view_runs'))
);
--> statement-breakpoint
ALTER TABLE "llm_prompt_audit" ADD CONSTRAINT "llm_prompt_audit_prompt_id_llm_prompt_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."llm_prompt"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "llm_prompt_audit_task_idx" ON "llm_prompt_audit" USING btree ("task","created_at");