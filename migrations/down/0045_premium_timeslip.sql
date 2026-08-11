-- Down for 0045_premium_timeslip (studio ↪ Reference: img2img init image).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
-- Dropping the column only forgets WHICH image seeded queued/derived turns;
-- generated_image rows (and their params.referenceImageId provenance) survive.
ALTER TABLE "studio_turn" DROP COLUMN IF EXISTS "reference_image_id";
