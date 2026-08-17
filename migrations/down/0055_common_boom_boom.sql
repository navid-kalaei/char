-- Down for 0055_common_boom_boom (C11 — freeze the flat build price on the row).
-- Applied by `npm run db:rollback` inside a transaction.
--
-- Drops the enqueue-time price freeze on creator_build. Still-queued rows then
-- reserve/settle at CREATOR_BUILD_PRICE_MICRO (the pre-freeze behavior, and how
-- NULLs in this column are already read) — an already-held charge settles from
-- its durable settle anchor regardless, so no in-flight money path breaks.
ALTER TABLE "creator_build" DROP COLUMN IF EXISTS "price_micro";
