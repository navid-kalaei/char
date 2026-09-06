CREATE TABLE "catalog_cost_auto" (
	"id" uuid PRIMARY KEY NOT NULL,
	"model_id" text NOT NULL,
	"backend_model" text NOT NULL,
	"cost_in" numeric(12, 6) NOT NULL,
	"cost_out" numeric(12, 6) NOT NULL,
	"observed_in" numeric(12, 6) NOT NULL,
	"observed_out" numeric(12, 6) NOT NULL,
	"basis" jsonb NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"pending_lower_since" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_cost_auto_backend_uq" ON "catalog_cost_auto" USING btree ("model_id","backend_model");