-- VT-100: the owner's image viewer showed the COMPOSED provider prompt (the
-- subject anchor, or the studio's booru string, which studio.md marks
-- server-only) as "made with", and "Reuse this prompt" pasted it into the
-- Studio. `user_prompt` keeps the words the user typed beside it; `prompt`
-- stays what the renderer and the screen saw. The render task carries it to a
-- late (sweeper) delivery.
ALTER TABLE "generated_image" ADD COLUMN "user_prompt" text;--> statement-breakpoint
ALTER TABLE "image_render_task" ADD COLUMN "user_prompt" text;--> statement-breakpoint
-- Studio images already have their user's words: the turn that rendered them.
-- A human-typed image from before this column stays NULL (its stored prompt
-- has the anchor fused in), so the viewer shows no prompt rather than a
-- composed one.
UPDATE "generated_image" gi
   SET "user_prompt" = t."user_text"
  FROM "studio_turn" t
 WHERE t."user_id" = gi."user_id"
   AND t."image_ids" ? gi."id";
