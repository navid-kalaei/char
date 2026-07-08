CREATE TABLE "character_avatar" (
	"hash" text PRIMARY KEY NOT NULL,
	"bytes" "bytea" NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "persona" ADD COLUMN "avatar_blob" "bytea";