CREATE TABLE "user_crypto" (
	"user_id" text PRIMARY KEY NOT NULL,
	"kdf" text NOT NULL,
	"kdf_params" jsonb NOT NULL,
	"salt" text NOT NULL,
	"wrapped_master_key" text NOT NULL,
	"recovery_wrapped_master_key" text NOT NULL,
	"auth_proof_hash" text NOT NULL,
	"recovery_auth_proof_hash" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
-- Hand-edited: NOT VALID (drizzle-kit cannot emit it). The check binds every
-- row inserted or updated from here on, and skips validating existing rows, so
-- slice-1 private chats created before keys existed (dev only) are tolerated
-- until something UPDATEs them (an UPDATE re-checks the row).
ALTER TABLE "chat" ADD CONSTRAINT "chat_private_wrapped_dek_ck" CHECK (NOT "chat"."private" OR "chat"."wrapped_dek" IS NOT NULL) NOT VALID;
