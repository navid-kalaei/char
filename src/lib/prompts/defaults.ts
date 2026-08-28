// Default per-user prompt settings (audit item #5). These were Zod `.default("…")`
// literals inline in settings-schema.ts; centralized here so the shipped defaults
// live with the rest of the prompt surface. Pure leaf — imports nothing.
// settings-schema.ts references these as its `.default(…)` values.

/** Default `systemPrompt` — the roleplay engine instruction ({{char}}/{{user}}
 *  macros expanded at compose time). Audit C2.
 *
 *  Ownership split (fragility rule 3 — one rule, one home): this prompt owns the
 *  ROLE and is user-overridable (settings, or a trusted card `system_prompt`
 *  replacing it wholesale); `buildStyleGuard` (prompts/composer.ts) owns the
 *  mechanics — names, length, the asterisk/double-quote conventions, and
 *  never-narrate-user — because it is appended to every turn and no user or
 *  card edit can drop it.
 *  The old text stated the formatting rules a second time, and told the model to
 *  use "reserved language for thoughts", which defines no convention at all. */
export const DEFAULT_SYSTEM_PROMPT =
  "You are a roleplay engine. Reply as {{char}} would, staying fully in character. Never break character and never describe yourself as an AI.";

/** Default `summaryPrompt` — the user-turn instruction for the running summary.
 *
 *  Ownership split (audit S2, fragility rule 3 — one rule, one home): the LENGTH
 *  and the PRIORITY of what to preserve belong to the budget-driven rule the
 *  summariser prepends ("Compress to at most N tokens. Preserve, in priority
 *  order: …"), which is derived from the live model's actual token cap. This
 *  template owns STYLE only, so a user editing it cannot contradict the budget.
 *  The old text restated both — a second, half-disagreeing "preserve" list and a
 *  fixed 4–8 bullet count that fought the token cap. */
export const DEFAULT_SUMMARY_PROMPT =
  "Write the updated summary as terse bullet points, third person, present tense, no chit-chat.";
