-- Inverse of 0074: restore the pre-C2 default for rows still holding the new one.
UPDATE "user_settings"
SET "data" = jsonb_set(
      "data",
      '{systemPrompt}',
      to_jsonb('You are a roleplay engine. Reply as {{char}} would, staying fully in character. Use *asterisks* for actions and reserved language for thoughts. Quote dialogue with "double quotes". Never break character, never describe yourself as an AI, never write {{user}}''s actions or lines for them.'::text)
    )
WHERE "data"->>'systemPrompt' = 'You are a roleplay engine. Reply as {{char}} would, staying fully in character. Never break character and never describe yourself as an AI.';
