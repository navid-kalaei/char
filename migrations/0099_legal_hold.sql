-- L1 legal hold (legal-resilience-plan.md §4.1, slice S1): one table, read and
-- written only by src/lib/community/legal-hold.ts. No FK on user_id — a hold
-- must outlive the user row. Two partial indexes serve the two hot reads (the
-- sweeps' held-user subquery, the blob probe by hash). moderation_action gains
-- the `hold` / `release_hold` actions (CHECK regenerated from MODERATION_ACTIONS).
CREATE TABLE "legal_hold" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"image_hash" text,
	"reason" text NOT NULL,
	"reference" text,
	"placed_by" text NOT NULL,
	"placed_at" bigint NOT NULL,
	"until" bigint NOT NULL,
	"released_at" bigint,
	"released_by" text,
	"session_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "legal_hold_reason" CHECK (reason IN ('csam_report', 'takedown', 'law_enforcement', 'other'))
);
--> statement-breakpoint
ALTER TABLE "moderation_action" DROP CONSTRAINT "moderation_action_action";--> statement-breakpoint
CREATE INDEX "legal_hold_user_active_idx" ON "legal_hold" USING btree ("user_id") WHERE released_at IS NULL;--> statement-breakpoint
CREATE INDEX "legal_hold_hash_active_idx" ON "legal_hold" USING btree ("image_hash") WHERE released_at IS NULL;--> statement-breakpoint
ALTER TABLE "moderation_action" ADD CONSTRAINT "moderation_action_action" CHECK (action IN ('dismiss', 'remove', 'ban', 'hold', 'release_hold'));