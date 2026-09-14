-- Audit M1: a per-character avatar focal point for the chat room's art crops.
-- Nullable (null = DEFAULT_AVATAR_FOCAL_Y in lib/characters/avatar-focal.ts), so
-- no backfill. drizzle-kit also emitted a drop/re-add of image_render_task_origin:
-- that is 0086's hand-written change catching up in the snapshot (0086/0087 have
-- none), already live in the database, so it is removed here.
ALTER TABLE "character_lineage" ADD COLUMN "avatar_focal_y" real;--> statement-breakpoint
ALTER TABLE "character_lineage" ADD CONSTRAINT "character_lineage_avatar_focal_y_range" CHECK ((avatar_focal_y IS NULL) OR (avatar_focal_y >= 0 AND avatar_focal_y <= 1));
