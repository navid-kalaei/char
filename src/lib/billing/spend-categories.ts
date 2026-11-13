// The ONE user-facing spend-category mapping for wallet-ledger debits — the
// billing dashboard's "where did my money go" dimension. Pure and client-safe
// (no db, no server imports), like margin-sql.ts / ledger-labels.ts.
//
// A debit's category is derived from its (source, meta.kind, meta.task,
// meta.sessionId) at WRITE time — wallet.ts applyLedger calls debitCategory
// and stamps the typed, CHECK-constrained `spend_category` column on every
// debit row. Queries GROUP BY that column and never parse jsonb; a db-backed
// fixture test pins the stamp per producer shape (billing suite).
//
// Contract notes:
// - An untagged inference debit classifies as 'chat' (the fallback branch) —
//   permanent, so a future producer that forgets its meta tag still lands in a
//   category instead of vanishing.
// - Studio split (user decision 2026-08-25): an image debit WITH a sessionId
//   is "Studio · images"; the studio_turn llm_task is "Studio · conversation".
//   Images without a sessionId (chat composer, creator portraits) are Images.
// - meta.sessionId on CREDIT rows is a Stripe Checkout session — this module
//   only ever classifies debits, so the collision is out of scope here (the
//   detail-row labels in ledger-labels.ts disambiguate).

import type { LlmTask } from "@/lib/prompts/tasks";

export const SPEND_CATEGORIES = [
  "chat",
  "images",
  "studio_chat",
  "studio_images",
  "character",
  "privacy_pass",
  "character_unlock",
] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

export const SPEND_CATEGORY_LABEL: Record<SpendCategory, string> = {
  chat: "Chat",
  images: "Images",
  studio_chat: "Studio · conversation",
  studio_images: "Studio · images",
  character: "Character creation",
  privacy_pass: "Private chats",
  character_unlock: "Character unlocks",
};

/** Category for every registry task, exhaustive over the union: adding a task
 *  to LLM_TASKS without classifying it here is a COMPILE error, not a debit
 *  silently mis-bucketed as "chat". Internal platform-paid tasks (screens,
 *  opener, build stages) never produce a user debit, but are classified anyway
 *  so the record stays total. */
export const TASK_CATEGORY: Record<LlmTask, SpendCategory> = {
  enhance_description: "character",
  generate_personality: "character",
  generate_scenario: "character",
  generate_dialogue_examples: "character",
  generate_first_message: "character",
  generate_alternate_greeting: "character",
  image_prompt_from_character: "images",
  image_prompt_from_persona: "images",
  image_prompt_from_scene: "images",
  image_screen: "images",
  publish_screen: "character",
  card_screen: "character",
  creator_build_identity: "character",
  creator_build_description: "character",
  creator_build_personality: "character",
  creator_build_story: "character",
  creator_build_lore: "character",
  creator_build_voice: "character",
  creator_build_blueprint: "character",
  creator_build_profile: "character",
  creator_build_opening: "character",
  creator_build_greetings: "character",
  creator_build_dialogue: "character",
  creator_build_lore_entries: "character",
  studio_turn: "studio_chat",
  studio_opener: "studio_chat",
  creator_suggestion: "character",
};

/** Debit meta.kind values that name a product directly (see ledger-labels.ts). */
const KIND_CATEGORY: Record<string, SpendCategory> = {
  creator_suggestion: "character",
  creator_build: "character",
  // The Privacy Pass debit (lib/privacy/pass.ts): meta.kind = source = "privacy_pass".
  privacy_pass: "privacy_pass",
  // A paid-character unlock (lib/community/character-unlocks.ts):
  // meta.kind = source = "character_unlock".
  character_unlock: "character_unlock",
};

const MEMORY_SOURCES = ["summary", "extraction"] as const;

/** THE classifier — runs once per debit at the write chokepoint (applyLedger)
 *  to stamp `wallet_ledger.spend_category`. */
export function debitCategory(entry: {
  source: string | null;
  meta: Record<string, unknown> | null;
}): SpendCategory {
  if ((MEMORY_SOURCES as readonly string[]).includes(entry.source ?? "")) return "chat";
  const m = entry.meta ?? {};
  const kind = typeof m.kind === "string" ? m.kind : null;
  if (kind === "image_generation") {
    return typeof m.sessionId === "string" && m.sessionId ? "studio_images" : "images";
  }
  if (kind && KIND_CATEGORY[kind]) return KIND_CATEGORY[kind];
  if (kind === "llm_task") {
    const task = typeof m.task === "string" ? m.task : "";
    return TASK_CATEGORY[task as LlmTask] ?? "chat";
  }
  // Untagged inference debit = a chat turn (historical rows predate the tag).
  return "chat";
}
