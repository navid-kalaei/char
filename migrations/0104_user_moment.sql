CREATE TABLE "user_moment" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"shown_count" integer DEFAULT 0 NOT NULL,
	"first_shown_at" bigint,
	"last_shown_at" bigint,
	"dismissed_at" bigint,
	"clicked_at" bigint,
	CONSTRAINT "user_moment_pkey" PRIMARY KEY("user_id","key")
);
