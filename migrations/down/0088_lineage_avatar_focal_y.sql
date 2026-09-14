-- Inverse of 0088: drops the focal point (a display preference; the art crop
-- falls back to the default).
ALTER TABLE "character_lineage" DROP CONSTRAINT IF EXISTS "character_lineage_avatar_focal_y_range";--> statement-breakpoint
ALTER TABLE "character_lineage" DROP COLUMN IF EXISTS "avatar_focal_y";
