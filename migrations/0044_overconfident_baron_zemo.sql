CREATE TABLE "studio_active" (
	"user_id" text NOT NULL,
	"character_lineage_id" text NOT NULL,
	"session_id" text NOT NULL,
	CONSTRAINT "studio_active_pkey" PRIMARY KEY("user_id","character_lineage_id")
);
--> statement-breakpoint
CREATE TABLE "studio_session" (
	"id" text PRIMARY KEY NOT NULL,
	"short_id" text NOT NULL,
	"user_id" text NOT NULL,
	"character_lineage_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"title_locked" boolean DEFAULT false NOT NULL,
	"low_balance_warned_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_turn" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"user_id" text NOT NULL,
	"seq" integer NOT NULL,
	"user_text" text NOT NULL,
	"status" text NOT NULL,
	"assistant" jsonb,
	"image_prompt" text,
	"model_id" text,
	"orientation" text,
	"images_requested" integer DEFAULT 0 NOT NULL,
	"image_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint,
	"created_at" bigint NOT NULL,
	CONSTRAINT "studio_turn_session_seq_key" UNIQUE("session_id","seq"),
	CONSTRAINT "studio_turn_status" CHECK (status IN ('queued', 'ready', 'declined', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "studio_session" ADD CONSTRAINT "studio_session_lineage_fkey" FOREIGN KEY ("character_lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_turn" ADD CONSTRAINT "studio_turn_session_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."studio_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "studio_session_short_id_uq" ON "studio_session" USING btree ("short_id");--> statement-breakpoint
CREATE INDEX "studio_session_user_char_idx" ON "studio_session" USING btree ("user_id","character_lineage_id");--> statement-breakpoint
CREATE INDEX "studio_session_user_updated_idx" ON "studio_session" USING btree ("user_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "studio_turn_session_idx" ON "studio_turn" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "studio_turn_user_idx" ON "studio_turn" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "studio_turn_queue_lease_idx" ON "studio_turn" USING btree ("status","next_attempt_at") WHERE "studio_turn"."status" = 'queued';