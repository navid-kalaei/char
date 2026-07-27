CREATE TABLE "image_catalog" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "image_catalog_data_obj" CHECK (jsonb_typeof(data) = 'object'::text)
);
