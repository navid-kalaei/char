-- Inverse of 0038_community_moderation_actions.sql (community slice 7a).
-- DESTRUCTIVE: `moderation_action` is the J audit log — who removed/banned what,
-- when, why, and each action's full cascade. Nothing re-derives it (tombstoned
-- rows record their kind but not the acting admin or the blast radius), so
-- dropping it erases the moderation trail permanently. `notification.reason`
-- loss is cosmetic (the entry falls back to its reason-less sentence). Schema
-- rollback tool only; for real recovery, restore a backup.
DROP TABLE IF EXISTS "moderation_action";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT IF EXISTS "notification_reason";--> statement-breakpoint
ALTER TABLE "notification" DROP COLUMN IF EXISTS "reason";
