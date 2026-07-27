-- Inverse of 0029_community_social.sql (community slice 3b).
-- Both tables are new and self-contained (no FKs into them), so dropping them
-- takes the CHECKs and the target index with them. DESTRUCTIVE: this discards
-- every reaction and every filed content report — for real recovery, restore a
-- backup rather than rolling forward again on top of this.
DROP TABLE IF EXISTS "reaction";
DROP TABLE IF EXISTS "content_report";
