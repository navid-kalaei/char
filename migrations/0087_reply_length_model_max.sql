-- Reply length: everyone moves to "Max" (model max).
--
-- DEFAULT_REPLY_TOKENS became 0 on 2026-09-03, but that only helps rows that
-- LACK the field — writeSettings persists the whole parsed object, so every
-- existing user still carries the old seed (300 in prod, 1024 before that) and
-- their chats inherit it. Same for a saved connection profile: switching to one
-- copies its connection back over, which would silently restore the old cap.
--
-- 0 = model max (bounded by REPLY_TOKENS_CEILING). Per-chat overrides
-- (chat.reply_tokens_override) are deliberately untouched — those were chosen.
-- Idempotent: re-running matches nothing.
UPDATE "user_settings"
SET "data" = jsonb_set("data", '{connection,maxTokens}', '0'::jsonb)
WHERE jsonb_typeof("data"->'connection') = 'object'
  AND ("data"->'connection'->>'maxTokens') IS DISTINCT FROM '0';
--> statement-breakpoint
UPDATE "user_settings"
SET "data" = jsonb_set("data", '{connectionProfiles}', (
      SELECT jsonb_agg(jsonb_set(p, '{connection,maxTokens}', '0'::jsonb))
      FROM jsonb_array_elements("data"->'connectionProfiles') AS p
    ))
WHERE "data" @? '$.connectionProfiles[*].connection.maxTokens ? (@ != 0)';
