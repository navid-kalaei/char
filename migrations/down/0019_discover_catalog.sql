-- Inverse of 0019: restore the old source→library-copy mapping shape of
-- `published_character`. Data is not restored (the forward migration dropped the
-- old rows); a rollback re-runs the boot backfill / republish to repopulate.
DROP TABLE "published_character";--> statement-breakpoint
CREATE TABLE "published_character" (
	"source_user_id" text NOT NULL,
	"source_character_id" text NOT NULL,
	"public_id" text NOT NULL,
	"published_at" bigint NOT NULL,
	CONSTRAINT "published_character_pkey" PRIMARY KEY("source_character_id","source_user_id")
);
