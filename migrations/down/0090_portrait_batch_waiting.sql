ALTER TABLE "creator_portrait_batch" DROP CONSTRAINT IF EXISTS "creator_portrait_batch_waiting";
ALTER TABLE "creator_portrait_batch" DROP COLUMN IF EXISTS "waiting";
