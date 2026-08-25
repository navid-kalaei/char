ALTER TABLE "notification" DROP CONSTRAINT "notification_kind";--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind" CHECK (kind IN ('reacted', 'commented', 'forked', 'fork_published', 'remixed', 'remix_published', 'content_removed', 'character_updated', 'build_ready'));
