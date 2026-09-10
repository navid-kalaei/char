DELETE FROM "image_render_task" WHERE origin = 'portrait_batch';--> statement-breakpoint
ALTER TABLE "image_render_task" DROP CONSTRAINT IF EXISTS "image_render_task_origin";--> statement-breakpoint
ALTER TABLE "image_render_task" ADD CONSTRAINT "image_render_task_origin" CHECK (origin IN ('images', 'studio_turn', 'creator_build'));
