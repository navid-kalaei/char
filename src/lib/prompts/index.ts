// Centralized prompt surface (audit item #5) — the ONE place the app's large LLM
// prompts live, so tuning is a single-module edit instead of a hunt across files.
//
// This barrel re-exports the PURE, client-safe prompt consts + builders only. The
// moderation POLICY loader (./moderation-policy) is DELIBERATELY NOT re-exported
// here: it reads the filesystem (server-only), so a client import of this barrel
// must never be able to pull `fs`. Import it directly from ./moderation-policy in
// server code (card-moderation.ts).

export { PROMPTS_VERSION } from "./version";
export { PRECEDENCE_PREAMBLE, buildStyleGuard, CONTINUITY_REMINDER } from "./composer";
export {
  SUMMARISER_PERSONA,
  buildExtractorSystemPrompt,
  COMBINED_SYSTEM_PROMPT_SUFFIX,
} from "./memory";
export { DEFAULT_SYSTEM_PROMPT, DEFAULT_SUMMARY_PROMPT } from "./defaults";
