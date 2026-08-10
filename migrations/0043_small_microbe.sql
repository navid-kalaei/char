CREATE TABLE "promo_audit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promo_campaign" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"config" jsonb NOT NULL,
	"budget_micro" bigint,
	"granted_micro" bigint DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_campaign_kind_chk" CHECK (kind IN ('redemption_code','topup_bonus')),
	CONSTRAINT "promo_campaign_status_chk" CHECK (status IN ('draft','active','paused','ended')),
	CONSTRAINT "promo_campaign_config_obj" CHECK (jsonb_typeof(config) = 'object'::text),
	CONSTRAINT "promo_campaign_granted_nonneg" CHECK (granted_micro >= 0),
	CONSTRAINT "promo_campaign_budget_chk" CHECK ((budget_micro IS NULL) OR (granted_micro <= budget_micro))
);
--> statement-breakpoint
CREATE TABLE "promo_code" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"code" text NOT NULL,
	"max_redemptions" integer,
	"redeemed_count" integer DEFAULT 0 NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_code_code_key" UNIQUE("code"),
	CONSTRAINT "promo_code_redeemed_chk" CHECK ((max_redemptions IS NULL) OR (redeemed_count <= max_redemptions))
);
--> statement-breakpoint
CREATE TABLE "promo_redemption" (
	"id" uuid PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"code_id" text,
	"user_id" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"remaining_micro" bigint NOT NULL,
	"expires_at" timestamp with time zone,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_redemption_campaign_dedupe_key" UNIQUE("campaign_id","dedupe_key"),
	CONSTRAINT "promo_redemption_remaining_chk" CHECK ((remaining_micro >= 0) AND (remaining_micro <= amount_micro))
);
--> statement-breakpoint
CREATE TABLE "provider_snapshot" (
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"user_id" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_snapshot_pkey" PRIMARY KEY("provider","kind","external_id")
);
--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "raw_body" text;--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "processed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webhook_event" ADD COLUMN "outcome" text;--> statement-breakpoint
CREATE INDEX "promo_code_campaign_idx" ON "promo_code" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "promo_redemption_user_expiry_idx" ON "promo_redemption" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX "promo_redemption_created_idx" ON "promo_redemption" USING btree ("created_at");