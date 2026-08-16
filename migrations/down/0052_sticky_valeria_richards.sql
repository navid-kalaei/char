-- Down for 0052_sticky_valeria_richards (margin-integrity-plan.md P6 — backend
-- cost history). Applied by `npm run db:rollback` inside a transaction.
--
-- Drops the append-only observation log written by the daily margin sweep. The
-- data is purely DIAGNOSTIC ("did this backend's price creep or jump?"), so
-- rolling back costs history and nothing operational: no guard, alert, price or
-- debit reads this table, and nothing references it by foreign key. It is not
-- user-keyed either, so there is nothing to scrub or preserve for erasure.
DROP TABLE IF EXISTS "provider_price_history";
