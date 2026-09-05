ALTER TABLE "creator_cast_member" ADD COLUMN "visual" jsonb;--> statement-breakpoint
ALTER TABLE "creator_cast_member" ADD COLUMN "reference_image_id" text;--> statement-breakpoint
ALTER TABLE "studio_session" ADD COLUMN "visual_override" jsonb;