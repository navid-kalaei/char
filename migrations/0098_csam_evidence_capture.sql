-- CSAM evidence capture (docs/roadmap/engineering/csam-evidence-capture-and-
-- preservation.md §5): the ORIGINAL upload (sealed) + its sha256/md5, the
-- request context (IP, user agent, door, filename, source URL, session) and an
-- uploader snapshot taken at match time. From here on `bytes` holds CIPHERTEXT
-- (lib/crypto/evidence-box.ts, key CHAR_QUARANTINE_KEY). NOT NULL adds with no
-- default: if any quarantine row already exists this migration FAILS rather
-- than invent evidence — 0097 shipped nowhere but dev, so none should.
ALTER TABLE "upload_quarantine" ADD COLUMN "original_bytes" "bytea" NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "original_sha256" text NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "original_md5" text NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "original_filename" text;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "original_mime" text;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "key_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "client_ip" text;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "user_agent" text;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "upload_route" text NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD COLUMN "uploader_snapshot" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_quarantine" ADD CONSTRAINT "upload_quarantine_upload_route" CHECK (upload_route IN ('persona_avatar', 'character_avatar', 'cast_card', 'card_import', 'card_import_url'));