ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_kind_chk" CHECK (kind IN ('chat','summary'));--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_token_source_chk" CHECK (token_source IN ('provider','estimated'));--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_kind_chk" CHECK (kind IN ('credit','debit','refund','chargeback','adjustment'));--> statement-breakpoint
ALTER TABLE "wallet_reserve" ADD CONSTRAINT "wallet_reserve_status_chk" CHECK (status IN ('held','expired','settled','released'));