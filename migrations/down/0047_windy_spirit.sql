-- Down for 0047_windy_spirit (studio slice 5 polish: best-image thumb column,
-- LLM opener text column, and the studio_first_free promo campaign kind).
-- Applied by `npm run db:rollback` inside a transaction; idempotent. Dropping
-- the columns only forgets which image was last selected and the generated
-- opener line — turns/images/promo grants already issued are unaffected.
-- Reverting the CHECK constraint is safe only once no promo_campaign row uses
-- 'studio_first_free' (the forward migration's singleton campaign would need
-- deleting first in an environment where this actually ran).
ALTER TABLE "studio_session" DROP COLUMN IF EXISTS "last_selected_image_id";
ALTER TABLE "studio_session" DROP COLUMN IF EXISTS "opener_text";
ALTER TABLE "promo_campaign" DROP CONSTRAINT IF EXISTS "promo_campaign_kind_chk";
ALTER TABLE "promo_campaign" ADD CONSTRAINT "promo_campaign_kind_chk" CHECK (kind IN ('redemption_code','topup_bonus'));
