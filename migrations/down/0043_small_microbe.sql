-- Down for 0043_small_microbe (promo engine + provider-loss resilience tables).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
-- Promo ledger rows (wallet_ledger source='promo') are NOT touched — the ledger
-- is append-only truth and survives a schema rollback by design.
DROP TABLE IF EXISTS "promo_redemption";
DROP TABLE IF EXISTS "promo_code";
DROP TABLE IF EXISTS "promo_campaign";
DROP TABLE IF EXISTS "promo_audit";
DROP TABLE IF EXISTS "provider_snapshot";
ALTER TABLE "webhook_event" DROP COLUMN IF EXISTS "raw_body";
ALTER TABLE "webhook_event" DROP COLUMN IF EXISTS "payload";
ALTER TABLE "webhook_event" DROP COLUMN IF EXISTS "user_id";
ALTER TABLE "webhook_event" DROP COLUMN IF EXISTS "processed_at";
ALTER TABLE "webhook_event" DROP COLUMN IF EXISTS "outcome";
