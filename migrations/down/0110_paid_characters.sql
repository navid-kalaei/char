-- Down for 0110_paid_characters (paid characters — admin-priced unlocks).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
-- Dropping character_unlock forgets every character a user PAID for (the debits
-- stay in wallet_ledger), and dropping the price columns makes every paid
-- character free. Restoring the old spend-category CHECK FAILS while any
-- 'character_unlock' debit exists — deliberately: those rows are financial
-- records, so roll back only on a database where no unlock was ever bought.
ALTER TABLE "character_lineage" DROP CONSTRAINT IF EXISTS "character_lineage_unlock_id_character_unlock_id_fk";
ALTER TABLE "character_lineage" DROP COLUMN IF EXISTS "unlock_id";
DROP TABLE IF EXISTS "character_price_change";
DROP TABLE IF EXISTS "character_unlock";
ALTER TABLE "published_character" DROP CONSTRAINT IF EXISTS "published_character_sale_lower";
ALTER TABLE "published_character" DROP CONSTRAINT IF EXISTS "published_character_sale_pair";
ALTER TABLE "published_character" DROP CONSTRAINT IF EXISTS "published_character_price_positive";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "priced_at";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "sale_ends_at";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "sale_price_micro";
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "price_micro";
ALTER TABLE "wallet_ledger" DROP CONSTRAINT IF EXISTS "wallet_ledger_spend_category_chk";
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_spend_category_chk" CHECK ((spend_category IS NULL) OR spend_category IN ('chat','images','studio_chat','studio_images','character','privacy_pass'));
