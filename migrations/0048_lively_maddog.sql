CREATE TABLE "creator_build" (
	"lineage_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"idea_id" text NOT NULL,
	"suggestion_id" text,
	"status" text NOT NULL,
	"sections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "creator_build_status" CHECK (status IN ('draft', 'ready')),
	CONSTRAINT "creator_build_sections_obj" CHECK (jsonb_typeof(sections) = 'object'::text)
);
--> statement-breakpoint
CREATE TABLE "creator_idea" (
	"id" text PRIMARY KEY NOT NULL,
	"short_id" text NOT NULL,
	"user_id" text NOT NULL,
	"text" text NOT NULL,
	"created_at" bigint NOT NULL,
	"last_opened_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creator_suggestion" (
	"id" text PRIMARY KEY NOT NULL,
	"idea_id" text NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"hook" text NOT NULL,
	"blurb" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "creator_suggestion_status" CHECK (status IN ('dealt', 'picked', 'skipped', 'dropped_dup')),
	CONSTRAINT "creator_suggestion_tags_arr" CHECK (jsonb_typeof(tags) = 'array'::text)
);
--> statement-breakpoint
ALTER TABLE "creator_build" ADD CONSTRAINT "creator_build_idea_fkey" FOREIGN KEY ("idea_id") REFERENCES "public"."creator_idea"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_build" ADD CONSTRAINT "creator_build_lineage_fkey" FOREIGN KEY ("lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_suggestion" ADD CONSTRAINT "creator_suggestion_idea_fkey" FOREIGN KEY ("idea_id") REFERENCES "public"."creator_idea"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "creator_build_idea_idx" ON "creator_build" USING btree ("idea_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_build_user_idx" ON "creator_build" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_idea_short_id_uq" ON "creator_idea" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_idea_user_text_uq" ON "creator_idea" USING btree ("user_id","text");--> statement-breakpoint
CREATE INDEX "creator_idea_user_opened_idx" ON "creator_idea" USING btree ("user_id","last_opened_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "creator_suggestion_idea_idx" ON "creator_suggestion" USING btree ("idea_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_suggestion_user_idx" ON "creator_suggestion" USING btree ("user_id");