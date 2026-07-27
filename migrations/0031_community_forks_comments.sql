CREATE TABLE "comment" (
	"id" text PRIMARY KEY NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"user_id" text,
	"body" text NOT NULL,
	"parent_id" text,
	"created_at" bigint NOT NULL,
	"removed_at" bigint,
	"removed_kind" text,
	CONSTRAINT "comment_target_kind" CHECK (target_kind IN ('character', 'chat', 'image')),
	CONSTRAINT "comment_removed_kind" CHECK (removed_kind IS NULL OR removed_kind IN ('author', 'moderation', 'account')),
	CONSTRAINT "comment_removed_pair" CHECK ((removed_at IS NULL) = (removed_kind IS NULL)),
	CONSTRAINT "comment_parent_not_self" CHECK (parent_id IS NULL OR parent_id <> id)
);
--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "forked_from_published_chat_id" text;--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "forked_from_seq" integer;--> statement-breakpoint
CREATE INDEX "comment_target_idx" ON "comment" USING btree ("target_kind","target_id","created_at");--> statement-breakpoint
CREATE INDEX "comment_parent_idx" ON "comment" USING btree ("parent_id") WHERE parent_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "published_chat_fork_idx" ON "published_chat" USING btree ("fork_of_published_chat_id") WHERE fork_of_published_chat_id IS NOT NULL AND removed_at IS NULL;