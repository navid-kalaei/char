-- Inverse of 0040_task_run_failure_reason.sql. Drops the two failure columns;
-- the recorded reasons are lost (they exist nowhere else — the GlitchTip mirror
-- is derived and retention-bounded), but no run row itself is touched.
ALTER TABLE "llm_task_run" DROP COLUMN IF EXISTS "failure_detail";--> statement-breakpoint
ALTER TABLE "llm_task_run" DROP COLUMN IF EXISTS "failure_code";
