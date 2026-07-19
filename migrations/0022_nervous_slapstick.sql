CREATE TABLE "pending_trace_erasure" (
	"user_id" text PRIMARY KEY NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_attempt_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "pending_trace_erasure_attempt_idx" ON "pending_trace_erasure" USING btree ("last_attempt_at");