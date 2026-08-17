-- Down for 0054_hesitant_red_shift (task→model→route — per-serve attribution).
-- Applied by `npm run db:rollback` inside a transaction.
--
-- Drops the three attribution columns on usage_event. Purely observational
-- data (which task / real backend model / credential served) — no guard,
-- debit, or price reads them; rolling back costs analytics detail only.
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "task";
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "served_model";
ALTER TABLE "usage_event" DROP COLUMN IF EXISTS "served_credential";
