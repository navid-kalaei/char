CREATE TABLE "character_card_label" (
	"lineage_id" text NOT NULL,
	"card_id" text NOT NULL,
	"label" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "character_card_label_pkey" PRIMARY KEY("lineage_id","card_id")
);
--> statement-breakpoint
CREATE INDEX "character_card_label_lineage_idx" ON "character_card_label" USING btree ("lineage_id");