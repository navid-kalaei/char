DROP INDEX IF EXISTS "llm_task_run_short_id_uq";--> statement-breakpoint
ALTER TABLE "llm_task_run" DROP COLUMN "short_id";
