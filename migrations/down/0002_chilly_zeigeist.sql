-- Down for 0002_chilly_zeigeist (reserve settle-anchor columns + unsettled index).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
DROP INDEX IF EXISTS "wallet_reserve_unsettled_idx";
ALTER TABLE "wallet_reserve" DROP COLUMN IF EXISTS "settle_meta";
ALTER TABLE "wallet_reserve" DROP COLUMN IF EXISTS "actual_cost_micro";
