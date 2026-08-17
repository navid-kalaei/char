-- Down for 0053_overrated_xavin (task→model→route — nominee model choice).
-- Applied by `npm run db:rollback` inside a transaction.
--
-- Drops the two enqueue-time freeze columns on creator_deal. Rolling back loses
-- WHICH model/price a queued hand was quoted at: still-queued rows then run the
-- admin pin and settle at SUGGESTION_PRICE_MICRO (the pre-freeze behavior, and
-- exactly how NULLs in these columns are already read), so no money path breaks
-- — a user who was quoted a pricier model gets the cheaper legacy price, an
-- undercharge, never an overcharge. Terminal rows only lose audit detail.
ALTER TABLE "creator_deal" DROP COLUMN IF EXISTS "model_id";
ALTER TABLE "creator_deal" DROP COLUMN IF EXISTS "price_micro";
