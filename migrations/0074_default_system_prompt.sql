-- Audit C2: DEFAULT_SYSTEM_PROMPT was rewritten (the "reserved language for
-- thoughts" nonsense removed, and the formatting rules dropped because
-- buildStyleGuard owns them). Changing the Zod `.default(…)` only helps rows
-- that LACK the field — writeSettings persists the whole parsed object, so every
-- existing user carries the old literal verbatim and would keep sending it.
--
-- Exact-string match, so a user who edited their prompt at all is untouched.
-- Idempotent: re-running matches nothing.
UPDATE "user_settings"
SET "data" = jsonb_set(
      "data",
      '{systemPrompt}',
      to_jsonb('You are a roleplay engine. Reply as {{char}} would, staying fully in character. Never break character and never describe yourself as an AI.'::text)
    )
WHERE "data"->>'systemPrompt' = 'You are a roleplay engine. Reply as {{char}} would, staying fully in character. Use *asterisks* for actions and reserved language for thoughts. Quote dialogue with "double quotes". Never break character, never describe yourself as an AI, never write {{user}}''s actions or lines for them.';
