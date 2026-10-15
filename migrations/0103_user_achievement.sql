CREATE TABLE "user_achievement" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"unlocked_at" bigint NOT NULL,
	"seen_at" bigint,
	CONSTRAINT "user_achievement_pkey" PRIMARY KEY("user_id","key")
);
