CREATE TABLE "notification" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_actor_user_id" text,
	"last_actor_at" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	"read_at" bigint,
	CONSTRAINT "notification_kind" CHECK (kind IN ('reacted', 'commented', 'forked', 'fork_published', 'remixed', 'remix_published', 'content_removed', 'character_updated')),
	CONSTRAINT "notification_target_kind" CHECK (target_kind IN ('character', 'chat', 'image', 'persona', 'chat_message', 'comment', 'bio'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "notification_open_idx" ON "notification" USING btree ("user_id","kind","target_kind","target_id") WHERE read_at IS NULL;--> statement-breakpoint
CREATE INDEX "notification_user_recent_idx" ON "notification" USING btree ("user_id","last_actor_at");--> statement-breakpoint
CREATE INDEX "character_lineage_current_card_idx" ON "character_lineage" USING btree ("current_card_id");