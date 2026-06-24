-- App-owned stat columns on the Better-Auth `user` table (Decision 1, Option B).
-- `user` itself is created/owned by `@better-auth/cli migrate`; these 5 columns +
-- 4 indexes are owned by Drizzle and tracked in __drizzle_migrations. This folds
-- in the former boot-time band-aid src/lib/auth/ensure-user-columns.ts.
-- Every statement is idempotent so it's a no-op on a DB that already has them.

-- Admin presence ("online now").
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "lastActiveAt" timestamptz;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_lastActiveAt_idx" ON "user" ("lastActiveAt");--> statement-breakpoint
-- Denormalized chat stats (admin users list sort/paginate).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "chatCount" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "messageCount" integer NOT NULL DEFAULT 0;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_chatCount_idx" ON "user" ("chatCount");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_messageCount_idx" ON "user" ("messageCount");--> statement-breakpoint
-- Denormalized token totals (admin users list sort by usage).
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "tokensSent" bigint NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "tokensReceived" bigint NOT NULL DEFAULT 0;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_tokensTotal_idx" ON "user" (("tokensSent" + "tokensReceived"));