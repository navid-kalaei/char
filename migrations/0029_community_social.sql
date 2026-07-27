CREATE TABLE "content_report" (
	"id" text PRIMARY KEY NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"reporter_user_id" text NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"created_at" bigint NOT NULL,
	"resolved_at" bigint,
	"resolved_by" text,
	"resolution" text,
	CONSTRAINT "content_report_target_kind" CHECK (target_kind IN ('character', 'chat', 'image', 'persona', 'chat_message', 'comment', 'bio')),
	CONSTRAINT "content_report_reason" CHECK (reason IN ('underage', 'nonconsensual', 'harassment', 'spam', 'other'))
);
--> statement-breakpoint
CREATE TABLE "reaction" (
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"emoji" text NOT NULL,
	"user_id" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "reaction_target_kind_target_id_emoji_user_id_pk" PRIMARY KEY("target_kind","target_id","emoji","user_id"),
	CONSTRAINT "reaction_target_kind" CHECK (target_kind IN ('character', 'persona', 'image', 'chat_message')),
	CONSTRAINT "reaction_emoji" CHECK (emoji IN ('❤️', '🔥', '😂', '😭', '😳', '👀'))
);
--> statement-breakpoint
CREATE INDEX "content_report_target_idx" ON "content_report" USING btree ("target_kind","target_id");