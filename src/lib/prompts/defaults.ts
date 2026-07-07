// Default per-user prompt settings (audit item #5). These were Zod `.default("…")`
// literals inline in settings-schema.ts; centralized here so the shipped defaults
// live with the rest of the prompt surface. Pure leaf — imports nothing.
// Byte-identical to the old inline defaults; settings-schema.ts references these.

/** Default `systemPrompt` — the roleplay engine instruction ({{char}}/{{user}}
 *  macros expanded at compose time). */
export const DEFAULT_SYSTEM_PROMPT =
  'You are a roleplay engine. Reply as {{char}} would, staying fully in character. Use *asterisks* for actions and reserved language for thoughts. Quote dialogue with "double quotes". Never break character, never describe yourself as an AI, never write {{user}}\'s actions or lines for them.';

/** Default `summaryPrompt` — the user-turn instruction for the running summary. */
export const DEFAULT_SUMMARY_PROMPT =
  "Summarise the roleplay so far in 4–8 bullet points. Preserve: key facts about {{char}} and {{user}}, the current scene/location, unresolved threads, emotional state, and any commitments made. Write in third person, present tense, no chit-chat.";
