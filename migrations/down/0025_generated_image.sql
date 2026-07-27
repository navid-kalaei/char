-- Down for 0025_generated_image (community slice 2a).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
-- ⚠ Dropping this table discards the provenance registry — the R2 objects survive
-- (nothing here deletes blobs) but become unreferenced, and every image that was
-- eligible to go public loses its proof of origin. Restore from a backup rather
-- than re-generating if any image is already published.
DROP TABLE IF EXISTS "generated_image";
