CREATE TABLE "moderation_action" (
	"id" text PRIMARY KEY NOT NULL,
	"admin_user_id" text NOT NULL,
	"action" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"reason" text NOT NULL,
	"cascade" jsonb NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "moderation_action_action" CHECK (action IN ('dismiss', 'remove', 'ban')),
	CONSTRAINT "moderation_action_target_kind" CHECK (target_kind IN ('character', 'chat', 'image', 'persona', 'chat_message', 'comment', 'bio', 'account')),
	CONSTRAINT "moderation_action_reason" CHECK (reason IN ('underage', 'nonconsensual', 'harassment', 'spam', 'other'))
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "reason" text;--> statement-breakpoint
CREATE INDEX "moderation_action_target_idx" ON "moderation_action" USING btree ("target_kind","target_id");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_reason" CHECK (reason IS NULL OR reason IN ('underage', 'nonconsensual', 'harassment', 'spam', 'other'));