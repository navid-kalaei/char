CREATE TABLE "published_persona" (
	"public_id" text PRIMARY KEY NOT NULL,
	"source_user_id" text,
	"source_persona_id" text NOT NULL,
	"current_seq" integer NOT NULL,
	"published_at" bigint NOT NULL,
	"removed_at" bigint,
	"removed_kind" text,
	CONSTRAINT "published_persona_removed_kind" CHECK (removed_kind IS NULL OR removed_kind IN ('author', 'moderation', 'account')),
	CONSTRAINT "published_persona_removed_pair" CHECK ((removed_at IS NULL) = (removed_kind IS NULL))
);
--> statement-breakpoint
CREATE TABLE "published_persona_version" (
	"public_id" text NOT NULL,
	"seq" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"avatar_blob" "bytea",
	"screen_verdict" text NOT NULL,
	"published_at" bigint NOT NULL,
	CONSTRAINT "published_persona_version_public_id_seq_pk" PRIMARY KEY("public_id","seq"),
	CONSTRAINT "published_persona_version_verdict" CHECK (screen_verdict IN ('allow', 'flag'))
);
--> statement-breakpoint
ALTER TABLE "persona" ADD COLUMN "based_on_public_id" text;--> statement-breakpoint
ALTER TABLE "persona" ADD COLUMN "based_on_seq" integer;--> statement-breakpoint
ALTER TABLE "published_persona_version" ADD CONSTRAINT "published_persona_version_public_id_fkey" FOREIGN KEY ("public_id") REFERENCES "public"."published_persona"("public_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "published_persona_source_idx" ON "published_persona" USING btree ("source_user_id","source_persona_id");--> statement-breakpoint
-- ── Hand-written (Better-Auth-owned `user` table — outside drizzle-kit's diff,
-- precedent: 0024_user_handle.sql; mirrored by hand in src/db/schema/auth.ts). ──
-- The §10.2 profile avatar: a POINTER to a picked generated image's content
-- hash, resolved against `generated_image` at read time (pick-only — profile
-- avatars are never generated fresh and never copy bytes; a deleted image
-- simply falls back to the initials avatar).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "avatar_image_hash" text;--> statement-breakpoint
-- Partial: only users who picked an avatar (most never will), and the /img
-- serving route's reverse lookup ("is this hash someone's public profile
-- avatar?") only ever probes non-NULL values.
CREATE INDEX IF NOT EXISTS "user_avatar_image_hash_idx" ON "user" USING btree ("avatar_image_hash") WHERE "avatar_image_hash" IS NOT NULL;