-- Down for 0102_signup_grant_kind (the signup_grant promo campaign kind — the
-- flat welcome credit, docs/architecture/promotions.md). Applied by
-- `npm run db:rollback` inside a transaction; idempotent. Reverting the CHECK
-- is safe only once no promo_campaign row uses 'signup_grant': end the
-- 'signup-grant' campaign and delete it (its redemptions first) before rolling
-- back in an environment where the grant actually ran.
ALTER TABLE "promo_campaign" DROP CONSTRAINT IF EXISTS "promo_campaign_kind_chk";
ALTER TABLE "promo_campaign" ADD CONSTRAINT "promo_campaign_kind_chk" CHECK (kind IN ('redemption_code','topup_bonus','studio_first_free'));
