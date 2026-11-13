CREATE TABLE "character_price_change" (
	"id" text PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"price_micro" bigint,
	"sale_price_micro" bigint,
	"sale_ends_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_unlock" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"public_id" text NOT NULL,
	"seller_user_id" text NOT NULL,
	"price_micro" bigint NOT NULL,
	"list_price_micro" bigint NOT NULL,
	"version_seq" integer NOT NULL,
	"created_at" bigint NOT NULL,
	"revoked_at" bigint,
	"revoked_reason" text,
	CONSTRAINT "character_unlock_price_positive" CHECK (price_micro > 0 AND list_price_micro >= price_micro),
	CONSTRAINT "character_unlock_revoked_reason_chk" CHECK (revoked_reason IS NULL OR revoked_reason IN ('refund', 'chargeback', 'admin')),
	CONSTRAINT "character_unlock_revoked_pair" CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
--> statement-breakpoint
ALTER TABLE "wallet_ledger" DROP CONSTRAINT "wallet_ledger_spend_category_chk";--> statement-breakpoint
ALTER TABLE "character_lineage" ADD COLUMN "unlock_id" text;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "price_micro" bigint;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "sale_price_micro" bigint;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "sale_ends_at" bigint;--> statement-breakpoint
ALTER TABLE "published_character" ADD COLUMN "priced_at" bigint;--> statement-breakpoint
ALTER TABLE "character_price_change" ADD CONSTRAINT "character_price_change_public_id_fkey" FOREIGN KEY ("public_id") REFERENCES "public"."published_character"("public_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_unlock" ADD CONSTRAINT "character_unlock_public_id_fkey" FOREIGN KEY ("public_id") REFERENCES "public"."published_character"("public_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "character_price_change_public_idx" ON "character_price_change" USING btree ("public_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "character_unlock_live_uq" ON "character_unlock" USING btree ("user_id","public_id") WHERE revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "character_unlock_public_idx" ON "character_unlock" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "character_unlock_user_idx" ON "character_unlock" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "character_lineage" ADD CONSTRAINT "character_lineage_unlock_id_character_unlock_id_fk" FOREIGN KEY ("unlock_id") REFERENCES "public"."character_unlock"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "published_character" ADD CONSTRAINT "published_character_price_positive" CHECK ((price_micro IS NULL) OR (price_micro > 0));--> statement-breakpoint
ALTER TABLE "published_character" ADD CONSTRAINT "published_character_sale_pair" CHECK ((sale_price_micro IS NULL) = (sale_ends_at IS NULL));--> statement-breakpoint
ALTER TABLE "published_character" ADD CONSTRAINT "published_character_sale_lower" CHECK ((sale_price_micro IS NULL) OR (price_micro IS NOT NULL AND sale_price_micro > 0 AND sale_price_micro < price_micro));--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_spend_category_chk" CHECK ((spend_category IS NULL) OR spend_category IN ('chat','images','studio_chat','studio_images','character','privacy_pass','character_unlock'));