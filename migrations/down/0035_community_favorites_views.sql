-- Inverse of 0035_community_favorites_views.sql (community slice 6a).
-- DESTRUCTIVE: `favorite` is the only record of what each user privately saved
-- (nothing re-derives it — favorites are silent, so there is no notification or
-- activity trail to rebuild from), and dropping `entity_view` discards the 24 h
-- dedupe state, so every viewer counts again on their next visit while the
-- `view_count` counters on the published_* rows keep their existing totals.
-- Schema rollback tool only; for real recovery, restore a backup.
DROP TABLE IF EXISTS "favorite";--> statement-breakpoint
DROP TABLE IF EXISTS "entity_view";
