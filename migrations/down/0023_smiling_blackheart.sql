-- Inverse of 0023: drop the sink attribution. After this, ANY platform can discharge
-- ANY queued erasure — including FakePlatform, which has no durable copy and reports
-- "nothing found" for every user. Only safe while CHAR_PROMPT_PLATFORM has never been
-- flipped away from the sink that holds the traces.
ALTER TABLE "pending_trace_erasure" DROP COLUMN IF EXISTS "platform";
