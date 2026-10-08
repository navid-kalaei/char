-- CSAM upload screen (L19): the sealed quarantine for a hash-matched upload
-- (18 U.S.C. § 2258A preservation — never served, never deleted with the
-- account), plus the reserved report reason `csam_hash_match` and the
-- report-only target kind `upload` that point at it. The moderation_action and
-- notification reason CHECKs re-derive from the same REPORT_REASONS union.
CREATE TABLE "upload_quarantine" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"report_id" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "content_report" DROP CONSTRAINT "content_report_target_kind";--> statement-breakpoint
ALTER TABLE "content_report" DROP CONSTRAINT "content_report_reason";--> statement-breakpoint
ALTER TABLE "moderation_action" DROP CONSTRAINT "moderation_action_reason";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_reason";--> statement-breakpoint
CREATE INDEX "upload_quarantine_user_idx" ON "upload_quarantine" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_target_kind" CHECK (target_kind IN ('character', 'chat', 'image', 'persona', 'chat_message', 'comment', 'bio', 'upload'));--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_reason" CHECK (reason IN ('underage', 'nonconsensual', 'harassment', 'spam', 'other', 'csam_hash_match'));--> statement-breakpoint
ALTER TABLE "moderation_action" ADD CONSTRAINT "moderation_action_reason" CHECK (reason IN ('underage', 'nonconsensual', 'harassment', 'spam', 'other', 'csam_hash_match'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_reason" CHECK (reason IS NULL OR reason IN ('underage', 'nonconsensual', 'harassment', 'spam', 'other', 'csam_hash_match'));