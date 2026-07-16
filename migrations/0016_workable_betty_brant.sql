CREATE TABLE "chat_scene_state" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"seq" integer NOT NULL,
	"origin" text DEFAULT 'extracted' NOT NULL,
	"scene" jsonb NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_scene_state" ADD CONSTRAINT "chat_scene_state_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_scene_state_chat_seq_idx" ON "chat_scene_state" USING btree ("chat_id","seq" DESC NULLS FIRST);