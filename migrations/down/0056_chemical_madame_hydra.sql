-- Inverse of 0056 (drop provider_price_history): recreate the table exactly as
-- 0052 defined it. The recorded observations themselves are NOT restored — the
-- table was diagnostic-only price history; restore from a backup if the data
-- itself is ever needed.
CREATE TABLE "provider_price_history" (
	"observed_at" date NOT NULL,
	"model_id" text NOT NULL,
	"input_per_m_micro" bigint NOT NULL,
	"output_per_m_micro" bigint NOT NULL,
	CONSTRAINT "provider_price_history_pkey" PRIMARY KEY("observed_at","model_id")
);
