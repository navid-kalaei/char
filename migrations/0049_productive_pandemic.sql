CREATE TABLE "creator_deal" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"idea_id" text NOT NULL,
	"status" text NOT NULL,
	"cap" integer NOT NULL,
	"dealt" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" bigint,
	"failure" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "creator_deal_status" CHECK (status IN ('queued', 'done', 'failed')),
	CONSTRAINT "creator_deal_cap" CHECK (cap > 0)
);
--> statement-breakpoint
ALTER TABLE "creator_deal" ADD CONSTRAINT "creator_deal_idea_fkey" FOREIGN KEY ("idea_id") REFERENCES "public"."creator_idea"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_deal_live_uq" ON "creator_deal" USING btree ("idea_id") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "creator_deal_lease_idx" ON "creator_deal" USING btree ("next_attempt_at") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "creator_deal_user_idx" ON "creator_deal" USING btree ("user_id");