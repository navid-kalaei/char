-- pgvector: required by vector_memory.embedding (vector(384)). drizzle-kit does
-- not emit CREATE EXTENSION, so it is hand-added here as the first statement.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "chat" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"character_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"summarised_through" integer DEFAULT 0 NOT NULL,
	"vector_indexed_through" integer DEFAULT 0 NOT NULL,
	"authors_note" text DEFAULT '' NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_active" (
	"user_id" text NOT NULL,
	"character_id" text NOT NULL,
	"chat_id" text NOT NULL,
	CONSTRAINT "chat_active_pkey" PRIMARY KEY("character_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "chat_message" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"at" bigint NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"swipe_id" integer,
	CONSTRAINT "chat_message_chat_id_seq_key" UNIQUE("chat_id","seq")
);
--> statement-breakpoint
CREATE TABLE "message_swipe" (
	"message_id" text NOT NULL,
	"idx" integer NOT NULL,
	"content" text NOT NULL,
	CONSTRAINT "message_swipe_pkey" PRIMARY KEY("idx","message_id")
);
--> statement-breakpoint
CREATE TABLE "character_archive" (
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"added_at" bigint NOT NULL,
	CONSTRAINT "character_archive_pkey" PRIMARY KEY("item_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "character_card" (
	"card_id" text PRIMARY KEY NOT NULL,
	"card" jsonb NOT NULL,
	"avatar_hash" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "character_card_card_obj" CHECK (jsonb_typeof(card) = 'object'::text)
);
--> statement-breakpoint
CREATE TABLE "character_imported" (
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"added_at" bigint NOT NULL,
	CONSTRAINT "character_imported_pkey" PRIMARY KEY("item_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "character_pointer" (
	"user_id" text NOT NULL,
	"card_id" text NOT NULL,
	"source" text NOT NULL,
	"tags_override" jsonb,
	"added_at" bigint NOT NULL,
	CONSTRAINT "character_pointer_pkey" PRIMARY KEY("card_id","user_id"),
	CONSTRAINT "character_pointer_tags_arr" CHECK ((tags_override IS NULL) OR (jsonb_typeof(tags_override) = 'array'::text))
);
--> statement-breakpoint
CREATE TABLE "published_character" (
	"source_user_id" text NOT NULL,
	"source_character_id" text NOT NULL,
	"public_id" text NOT NULL,
	"published_at" bigint NOT NULL,
	CONSTRAINT "published_character_pkey" PRIMARY KEY("source_character_id","source_user_id")
);
--> statement-breakpoint
CREATE TABLE "lorebook" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"globally_enabled" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lorebook_character" (
	"lorebook_id" text NOT NULL,
	"character_id" text NOT NULL,
	CONSTRAINT "lorebook_character_pkey" PRIMARY KEY("character_id","lorebook_id")
);
--> statement-breakpoint
CREATE TABLE "lorebook_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"lorebook_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"keys" text[] DEFAULT '{""}' NOT NULL,
	"secondary_keys" text[] DEFAULT '{""}' NOT NULL,
	"selective_logic" integer DEFAULT 0 NOT NULL,
	"use_probability" boolean DEFAULT false NOT NULL,
	"probability" integer DEFAULT 100 NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"constant" boolean DEFAULT false NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"depth" integer DEFAULT 4 NOT NULL,
	"scan_depth" integer DEFAULT 4 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"case_insensitive" boolean DEFAULT true NOT NULL,
	"match_whole_word" boolean DEFAULT true NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "persona" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"depth" integer DEFAULT 2 NOT NULL,
	"role" integer DEFAULT 0 NOT NULL,
	"lorebook" text DEFAULT '' NOT NULL,
	"lock_to_character" boolean DEFAULT false NOT NULL,
	"lock_to_chat" boolean DEFAULT false NOT NULL,
	"avatar_path" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "persona_pref" (
	"user_id" text PRIMARY KEY NOT NULL,
	"active_id" text,
	"default_id" text
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "app_settings_data_obj" CHECK (jsonb_typeof(data) = 'object'::text)
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "user_settings_data_obj" CHECK (jsonb_typeof(data) = 'object'::text)
);
--> statement-breakpoint
CREATE TABLE "char_health" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "char_health_data_obj" CHECK (jsonb_typeof(data) = 'object'::text)
);
--> statement-breakpoint
CREATE TABLE "deleted_account_audit" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "deleted_account_audit_data_obj" CHECK (jsonb_typeof(data) = 'object'::text)
);
--> statement-breakpoint
CREATE TABLE "user_secret" (
	"user_id" text NOT NULL,
	"secret_key" text NOT NULL,
	"entry_id" text NOT NULL,
	"value_enc" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "user_secret_pkey" PRIMARY KEY("secret_key","user_id")
);
--> statement-breakpoint
CREATE TABLE "usage_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"chat_id" text,
	"message_id" text,
	"swipe_id" integer,
	"character_id" text,
	"character_name" text,
	"prompt_tokens" integer NOT NULL,
	"completion_tokens" integer NOT NULL,
	"total_tokens" integer NOT NULL,
	"token_source" text NOT NULL,
	"ttft_ms" integer,
	"generation_duration_ms" integer,
	"cost_usd" numeric(12, 6) NOT NULL,
	"price_known" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"path" text,
	"props" jsonb,
	CONSTRAINT "analytics_event_props_obj" CHECK ((props IS NULL) OR (jsonb_typeof(props) = 'object'::text))
);
--> statement-breakpoint
CREATE TABLE "chat_rate_hit" (
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clawback_review" (
	"source" text NOT NULL,
	"ref_id" text NOT NULL,
	"reviewed_by" text NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	CONSTRAINT "clawback_review_pkey" PRIMARY KEY("ref_id","source")
);
--> statement-breakpoint
CREATE TABLE "payment_customer" (
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"customer_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_customer_pkey" PRIMARY KEY("provider","user_id")
);
--> statement-breakpoint
CREATE TABLE "payment_topup" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_topup_provider_provider_ref_key" UNIQUE("provider","provider_ref")
);
--> statement-breakpoint
CREATE TABLE "wallet" (
	"user_id" text PRIMARY KEY NOT NULL,
	"balance_micro" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"balance_after_micro" bigint NOT NULL,
	"source" text,
	"ref_id" text,
	"meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_ledger_meta_obj" CHECK ((meta IS NULL) OR (jsonb_typeof(meta) = 'object'::text))
);
--> statement-breakpoint
CREATE TABLE "wallet_reserve" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"model" text,
	"chat_id" text,
	"status" text DEFAULT 'held' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "webhook_event" (
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_event_pkey" PRIMARY KEY("event_id","provider")
);
--> statement-breakpoint
CREATE TABLE "vector_memory" (
	"user_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"idx" integer NOT NULL,
	"hash" bigint NOT NULL,
	"content" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	CONSTRAINT "vector_memory_pkey" PRIMARY KEY("collection_id","hash","user_id")
);
--> statement-breakpoint
CREATE TABLE "chat_archive" (
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"added_at" bigint NOT NULL,
	CONSTRAINT "chat_archive_pkey" PRIMARY KEY("item_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "chat_deleted" (
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"added_at" bigint NOT NULL,
	CONSTRAINT "chat_deleted_pkey" PRIMARY KEY("item_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "chat_message" ADD CONSTRAINT "chat_message_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_swipe" ADD CONSTRAINT "message_swipe_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "public"."chat_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lorebook_character" ADD CONSTRAINT "lorebook_character_lorebook_id_fkey" FOREIGN KEY ("lorebook_id") REFERENCES "public"."lorebook"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lorebook_entry" ADD CONSTRAINT "lorebook_entry_lorebook_id_fkey" FOREIGN KEY ("lorebook_id") REFERENCES "public"."lorebook"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "persona_pref" ADD CONSTRAINT "persona_pref_active_id_fkey" FOREIGN KEY ("active_id") REFERENCES "public"."persona"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "persona_pref" ADD CONSTRAINT "persona_pref_default_id_fkey" FOREIGN KEY ("default_id") REFERENCES "public"."persona"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_user_char_idx" ON "chat" USING btree ("user_id","character_id");--> statement-breakpoint
CREATE INDEX "chat_user_idx" ON "chat" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "chat_message_chat_idx" ON "chat_message" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "character_archive_item_idx" ON "character_archive" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "character_imported_item_idx" ON "character_imported" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "character_pointer_user_idx" ON "character_pointer" USING btree ("user_id","added_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "lorebook_user_idx" ON "lorebook" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "lorebook_entry_book_idx" ON "lorebook_entry" USING btree ("lorebook_id");--> statement-breakpoint
CREATE INDEX "persona_user_idx" ON "persona" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "usage_event_created_idx" ON "usage_event" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "usage_event_user_created_idx" ON "usage_event" USING btree ("user_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "analytics_event_name_ts_idx" ON "analytics_event" USING btree ("name","ts" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "analytics_event_user_ts_idx" ON "analytics_event" USING btree ("user_id","ts" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "chat_rate_hit_user_created_idx" ON "chat_rate_hit" USING btree ("user_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "wallet_negative_idx" ON "wallet" USING btree ("balance_micro") WHERE (balance_micro < 0);--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_ledger_source_ref_idx" ON "wallet_ledger" USING btree ("source","ref_id") WHERE (ref_id IS NOT NULL);--> statement-breakpoint
CREATE INDEX "wallet_ledger_user_idx" ON "wallet_ledger" USING btree ("user_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "wallet_reserve_held_idx" ON "wallet_reserve" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "vector_memory_scope_idx" ON "vector_memory" USING btree ("user_id","collection_id");--> statement-breakpoint
CREATE INDEX "chat_archive_item_idx" ON "chat_archive" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "chat_deleted_item_idx" ON "chat_deleted" USING btree ("item_id");