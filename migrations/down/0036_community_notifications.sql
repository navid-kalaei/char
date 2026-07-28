-- Inverse of 0036_community_notifications.sql (community slice 6b).
-- DESTRUCTIVE: `notification` is the only record of the inbox. Nothing
-- re-derives it — the rows are an event log, not a projection of the reaction /
-- comment / fork tables (aggregated counts and read state exist nowhere else),
-- so dropping it empties every user's inbox permanently. The source content is
-- untouched. Schema rollback tool only; for real recovery, restore a backup.
DROP INDEX IF EXISTS "character_lineage_current_card_idx";--> statement-breakpoint
DROP TABLE IF EXISTS "notification";
