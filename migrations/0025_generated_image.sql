-- Community slice 2a — the private generated-image registry + provenance store
-- (docs/roadmap/community/architecture.md §3.3 / §10.2, image-generator.md §3).
-- Additive: one new table, no existing table touched. Image BYTES live in
-- Cloudflare R2 keyed by `hash`; this table is the source of truth, the recovery
-- index, and the membership set every public-image gate checks.
CREATE TABLE "generated_image" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"character_lineage_id" text,
	"persona_id" text,
	"hash" text NOT NULL,
	"model_id" text NOT NULL,
	"prompt" text NOT NULL,
	"negative" text,
	"params" jsonb NOT NULL,
	"explicit" boolean NOT NULL,
	"screen_verdict" text NOT NULL,
	"screen_reason" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "generated_image_one_subject" CHECK ((character_lineage_id IS NULL) <> (persona_id IS NULL)),
	CONSTRAINT "generated_image_verdict" CHECK (screen_verdict IN ('allow', 'flag', 'refuse'))
);
--> statement-breakpoint
ALTER TABLE "generated_image" ADD CONSTRAINT "generated_image_character_lineage_id_fkey" FOREIGN KEY ("character_lineage_id") REFERENCES "public"."character_lineage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_image" ADD CONSTRAINT "generated_image_persona_id_fkey" FOREIGN KEY ("persona_id") REFERENCES "public"."persona"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "generated_image_hash_idx" ON "generated_image" USING btree ("hash");