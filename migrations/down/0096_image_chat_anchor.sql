ALTER TABLE "image_render_task" DROP CONSTRAINT IF EXISTS "image_render_task_chat_id_fkey";
ALTER TABLE "generated_image" DROP CONSTRAINT IF EXISTS "generated_image_chat_id_fkey";
ALTER TABLE "image_render_task" DROP COLUMN IF EXISTS "anchor_index";
ALTER TABLE "image_render_task" DROP COLUMN IF EXISTS "chat_id";
ALTER TABLE "generated_image" DROP COLUMN IF EXISTS "anchor_index";
ALTER TABLE "generated_image" DROP COLUMN IF EXISTS "chat_id";
