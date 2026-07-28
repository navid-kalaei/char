-- Inverse of 0034_community_published_images.sql (community slice 5c).
-- DESTRUCTIVE: `published_image` is the ONLY record that an image was ever
-- published — the bytes stay in R2 and the private `generated_image` row
-- survives, but every gallery placement, publisher attribution, creator-hide
-- flag and tombstone is gone, and the reactions/comments that point at those
-- public ids become orphans. Nothing re-derives it. Schema rollback tool only;
-- for real recovery, restore a backup.
DROP TABLE IF EXISTS "published_image";
