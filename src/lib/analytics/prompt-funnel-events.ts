// The prompt-task feature-adoption funnel event names (R22) — the ONE source the
// client emitter (generate-wand.tsx), the server allowlist (analytics-events.ts),
// and the dashboard query (prompt-analytics.ts) all derive from, so they can't
// drift into three parallel string lists (fragility rule 5). Pure constants module
// (no db/server imports) so the client bundle can import it safely.

export const PROMPT_FUNNEL_EVENTS = [
  "prompt_wand_shown",
  "prompt_wand_clicked",
  "prompt_generation_shown",
  "prompt_generation_accepted",
  "prompt_generation_abandoned",
] as const;

export type PromptFunnelEvent = (typeof PROMPT_FUNNEL_EVENTS)[number];
