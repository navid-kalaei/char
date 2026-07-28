CREATE TABLE "published_character_version" (
	"public_id" text NOT NULL,
	"seq" integer NOT NULL,
	"card_id" text NOT NULL,
	"screen_verdict" text,
	"published_at" bigint NOT NULL,
	CONSTRAINT "published_character_version_public_id_seq_pk" PRIMARY KEY("public_id","seq"),
	CONSTRAINT "published_character_version_verdict" CHECK (screen_verdict IS NULL OR screen_verdict IN ('allow', 'flag'))
);
--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "current_seq" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "featured_at" bigint;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "chat_started_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "view_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "removed_at" bigint;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "removed_kind" text;--> statement-breakpoint
ALTER TABLE "published_character_version" ADD CONSTRAINT "published_character_version_public_id_fkey" FOREIGN KEY ("public_id") REFERENCES "public"."published_character"("public_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "published_character_version_card_idx" ON "published_character_version" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "published_chat_character_idx" ON "published_chat" USING btree ("character_public_id") WHERE removed_at IS NULL;--> statement-breakpoint
ALTER TABLE "published_character" ADD CONSTRAINT "published_character_removed_kind" CHECK (removed_kind IS NULL OR removed_kind IN ('author', 'moderation', 'account'));--> statement-breakpoint
ALTER TABLE "published_character" ADD CONSTRAINT "published_character_removed_pair" CHECK ((removed_at IS NULL) = (removed_kind IS NULL));--> statement-breakpoint
-- §3.1 migration story: every EXISTING catalog row becomes version 1 of itself.
-- Publishing a version pins a card_id (it copies no bytes), so this is the whole
-- backfill: creator attribution is already `source_user_id`, and the avatars are
-- GRANDFATHERED (§10.2 — human-reviewed at curation time), which is exactly what
-- the NULL `screen_verdict` records: curated, never machine-screened.
--
-- IDEMPOTENT by the (public_id, seq) primary key: re-running this statement — the
-- character-publish test suite runs it a second time on purpose — inserts nothing
-- and cannot disturb a v2 that has since been published.
INSERT INTO "published_character_version" ("public_id", "seq", "card_id", "screen_verdict", "published_at")
SELECT "public_id", 1, "card_id", NULL, "published_at" FROM "published_character"
ON CONFLICT ("public_id", "seq") DO NOTHING;
