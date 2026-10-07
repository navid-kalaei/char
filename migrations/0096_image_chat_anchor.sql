-- Chat image mode's result cards were session-only React state: a refresh
-- dropped them, though the images themselves were in the library. The row now
-- remembers WHERE it was asked for — the chat and the index of the message the
-- card sits under — so the chat page rebuilds its cards on reload. NULL for
-- every non-chat origin; SET NULL when the chat goes (the image stays). The
-- render task carries the pair to a late (sweeper) delivery, like user_prompt.
ALTER TABLE "generated_image" ADD COLUMN "chat_id" text;--> statement-breakpoint
ALTER TABLE "generated_image" ADD COLUMN "anchor_index" integer;--> statement-breakpoint
ALTER TABLE "image_render_task" ADD COLUMN "chat_id" text;--> statement-breakpoint
ALTER TABLE "image_render_task" ADD COLUMN "anchor_index" integer;--> statement-breakpoint
ALTER TABLE "generated_image" ADD CONSTRAINT "generated_image_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_render_task" ADD CONSTRAINT "image_render_task_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE set null ON UPDATE no action;