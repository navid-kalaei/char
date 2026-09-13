-- Inverse of 0087: NOT RECOVERABLE — the per-user reply caps it overwrote are
-- gone (a data migration, not a schema change). Restoring the old seed for
-- everyone would be a second data loss, so this is a deliberate no-op; recover
-- from the pre-migration backup deploy.sh takes if you really need the values.
SELECT 1;
