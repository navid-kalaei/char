CREATE TABLE "search_term_daily" (
	"day" date NOT NULL,
	"term" text NOT NULL,
	"searches" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "search_term_daily_day_term_pk" PRIMARY KEY("day","term")
);
