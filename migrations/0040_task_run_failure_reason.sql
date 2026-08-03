-- Why a task run produced nothing. Until now a FAILED run and an ABANDONED one
-- were written identically (output NULL, outcome NULL), so a prompt version whose
-- model times out on every call was indistinguishable in /admin/analytics from one
-- users simply walked away from. Both columns are nullable and NULL on every
-- existing row: a historical run's reason is genuinely unknown, and backfilling a
-- guess would be worse than the gap.
--
-- No CHECK on failure_code (same reasoning as llm_task_run.task): the app is the
-- only writer, the closed set lives in TASK_FAILURE_CODES, and a DB-side list
-- would mean a migration every time a provider classification is added.
ALTER TABLE "llm_task_run" ADD COLUMN "failure_code" text;--> statement-breakpoint
ALTER TABLE "llm_task_run" ADD COLUMN "failure_detail" text;
