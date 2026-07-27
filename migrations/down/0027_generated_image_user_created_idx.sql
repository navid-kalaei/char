-- Inverse of 0027_generated_image_user_created_idx.sql: drop the listing index.
-- Data-free (an index, not a column), so this is fully reversible — the library
-- listing just degrades to a seq scan again.
DROP INDEX IF EXISTS "generated_image_user_created_idx";
