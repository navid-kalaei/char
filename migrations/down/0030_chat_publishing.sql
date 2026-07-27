-- Inverse of 0030_chat_publishing.sql (community slice 4a).
-- Message rows FK-cascade from published_chat, but drop them explicitly first so
-- the statement order never depends on the constraint. DESTRUCTIVE: this discards
-- every published chat and its frozen transcript — publications are contractually
-- permanent (tombstones, never deletion), so this is a schema rollback tool only;
-- for real recovery, restore a backup.
DROP TABLE IF EXISTS "published_chat_message";
DROP TABLE IF EXISTS "published_chat";
