CREATE TABLE "entity_view" (
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"viewer_hash" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "entity_view_target_kind_target_id_viewer_hash_pk" PRIMARY KEY("target_kind","target_id","viewer_hash"),
	CONSTRAINT "entity_view_target_kind" CHECK (target_kind IN ('character', 'chat', 'image'))
);
--> statement-breakpoint
CREATE TABLE "favorite" (
	"user_id" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "favorite_user_id_target_kind_target_id_pk" PRIMARY KEY("user_id","target_kind","target_id"),
	CONSTRAINT "favorite_target_kind" CHECK (target_kind IN ('character', 'chat', 'image'))
);
--> statement-breakpoint
CREATE INDEX "entity_view_at_idx" ON "entity_view" USING btree ("at");--> statement-breakpoint
CREATE INDEX "favorite_user_recent_idx" ON "favorite" USING btree ("user_id","target_kind","at");