CREATE TABLE "published_chat" (
	"public_id" text PRIMARY KEY NOT NULL,
	"source_chat_id" text NOT NULL,
	"publisher_user_id" text,
	"anonymous" boolean DEFAULT false NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"character_public_id" text NOT NULL,
	"character_card_id" text NOT NULL,
	"character_name" text NOT NULL,
	"persona_public_id" text NOT NULL,
	"persona_version_seq" integer NOT NULL,
	"fork_of_published_chat_id" text,
	"fork_point_seq" integer,
	"message_count" integer NOT NULL,
	"screen_verdict" text NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"fork_count" integer DEFAULT 0 NOT NULL,
	"published_at" bigint NOT NULL,
	"removed_at" bigint,
	"removed_kind" text,
	CONSTRAINT "published_chat_removed_kind" CHECK (removed_kind IS NULL OR removed_kind IN ('author', 'moderation', 'account')),
	CONSTRAINT "published_chat_removed_pair" CHECK ((removed_at IS NULL) = (removed_kind IS NULL)),
	CONSTRAINT "published_chat_verdict" CHECK (screen_verdict IN ('allow', 'flag'))
);
--> statement-breakpoint
CREATE TABLE "published_chat_message" (
	"published_chat_id" text NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	CONSTRAINT "published_chat_message_published_chat_id_seq_pk" PRIMARY KEY("published_chat_id","seq"),
	CONSTRAINT "published_chat_message_role" CHECK (role IN ('user', 'character'))
);
--> statement-breakpoint
ALTER TABLE "published_chat_message" ADD CONSTRAINT "published_chat_message_chat_id_fkey" FOREIGN KEY ("published_chat_id") REFERENCES "public"."published_chat"("public_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "published_chat_source_idx" ON "published_chat" USING btree ("publisher_user_id","source_chat_id");--> statement-breakpoint
CREATE INDEX "published_chat_persona_idx" ON "published_chat" USING btree ("persona_public_id") WHERE removed_at IS NULL;