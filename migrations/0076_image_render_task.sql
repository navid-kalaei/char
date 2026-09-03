CREATE TABLE "image_render_task" (
	"id" text PRIMARY KEY NOT NULL,
	"short_id" text NOT NULL,
	"provider" text NOT NULL,
	"task_id" text NOT NULL,
	"endpoint_id" text NOT NULL,
	"user_id" text NOT NULL,
	"model_id" text NOT NULL,
	"reserve_id" text,
	"character_lineage_id" text,
	"persona_id" text,
	"origin" text NOT NULL,
	"origin_ref" text,
	"session_id" text,
	"flow_id" text NOT NULL,
	"flow_name" text,
	"prompt" text NOT NULL,
	"negative" text,
	"params" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_poll_at" bigint,
	"image_id" text,
	"error" text,
	"submitted_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "image_render_task_one_subject" CHECK ((character_lineage_id IS NULL) <> (persona_id IS NULL)),
	CONSTRAINT "image_render_task_status" CHECK (status IN ('running', 'pending', 'delivered', 'failed', 'expired')),
	CONSTRAINT "image_render_task_origin" CHECK (origin IN ('images', 'studio_turn'))
);
--> statement-breakpoint
ALTER TABLE "image_render_task" ADD CONSTRAINT "image_render_task_character_lineage_id_fkey" FOREIGN KEY ("character_lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_render_task" ADD CONSTRAINT "image_render_task_persona_id_fkey" FOREIGN KEY ("persona_id") REFERENCES "public"."persona"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "image_render_task_short_id_uq" ON "image_render_task" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "image_render_task_provider_task_uq" ON "image_render_task" USING btree ("provider","task_id");--> statement-breakpoint
CREATE INDEX "image_render_task_open_idx" ON "image_render_task" USING btree ("next_poll_at") WHERE status IN ('running', 'pending');--> statement-breakpoint
CREATE INDEX "image_render_task_user_idx" ON "image_render_task" USING btree ("user_id");