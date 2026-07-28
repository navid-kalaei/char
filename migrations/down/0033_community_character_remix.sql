-- Inverse of 0033_community_character_remix.sql (community slice 5b).
-- DESTRUCTIVE: `character_remix` is the ONLY record of where a remix came from —
-- it is stamped once, at remix time, and pins the source VERSION (H1). Dropping
-- it erases every lineage chain, every "remix of …" badge and every family stat,
-- and there is nothing to re-derive them from (the remixer's card diverges the
-- moment they edit it). Schema rollback tool only; for real recovery, restore a
-- backup.
DROP INDEX IF EXISTS "published_character_source_lineage_idx";
DROP TABLE IF EXISTS "character_remix";
