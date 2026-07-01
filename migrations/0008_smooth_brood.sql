CREATE TABLE "chat_memory_entity" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"state" text DEFAULT '' NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"salience" integer DEFAULT 100 NOT NULL,
	"origin" text DEFAULT 'extracted' NOT NULL,
	"source_seq" integer,
	"first_seen_seq" integer,
	"last_seen_seq" integer,
	"promoted_to" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "extracted_through" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_memory_entity" ADD CONSTRAINT "chat_memory_entity_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "public"."chat"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_memory_entity_chat_idx" ON "chat_memory_entity" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chat_memory_entity_chat_type_idx" ON "chat_memory_entity" USING btree ("chat_id","type");