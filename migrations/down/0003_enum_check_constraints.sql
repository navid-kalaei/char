-- Down for 0003_enum_check_constraints (DB-level CHECK enforcement of the enum
-- columns). Applied by `npm run db:rollback` inside a transaction; idempotent.
ALTER TABLE "usage_event" DROP CONSTRAINT IF EXISTS "usage_event_kind_chk";
ALTER TABLE "usage_event" DROP CONSTRAINT IF EXISTS "usage_event_token_source_chk";
ALTER TABLE "wallet_ledger" DROP CONSTRAINT IF EXISTS "wallet_ledger_kind_chk";
ALTER TABLE "wallet_reserve" DROP CONSTRAINT IF EXISTS "wallet_reserve_status_chk";
