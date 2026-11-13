-- Down for 0109_privacy_pass (the Privacy Pass — private-encrypted-chats.md
-- §11.1). Applied by `npm run db:rollback` inside a transaction; idempotent.
-- Dropping privacy_pass forgets every pass a user PAID for (the debits stay in
-- wallet_ledger). Restoring the old spend-category CHECK FAILS while any
-- 'privacy_pass' debit exists — deliberately: those rows are financial records,
-- so roll back only on a database where no pass was ever bought.
DROP INDEX IF EXISTS "privacy_pass_due_idx";
DROP TABLE IF EXISTS "privacy_pass";
ALTER TABLE "wallet_ledger" DROP CONSTRAINT IF EXISTS "wallet_ledger_spend_category_chk";
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_spend_category_chk" CHECK ((spend_category IS NULL) OR spend_category IN ('chat','images','studio_chat','studio_images','character'));
