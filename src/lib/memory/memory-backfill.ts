// "Build memory from this history" — the opt-in backfill for an imported chat.
//
// An imported chat lands with its METERED memory pointers at the end of the history
// (createImportedChat), so the user's first reply doesn't silently drag a thousand
// messages through the summariser and the entity extractor and bill them for a chat
// they only just brought over. This is the lever that says "actually, do process it".
//
// It must therefore do two things honestly:
//   1. QUOTE first. The user is about to spend money; they get a number and a confirm
//      before anything runs.
//   2. QUEUE, don't run. The work is dozens of model calls on a long history — far
//      more than an HTTP request should hold open. resetMeteredMemory rewinds the
//      pointers, and the worker drains the backlog in bounded slices with retry.

import { isPrivateChat } from "@/lib/chat/private-chat";
import { readChatById, resetMeteredMemory } from "@/lib/chat/chats";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { canRunMemoryWork } from "@/lib/prompts/entitlement";
import { rollbackEntities } from "@/lib/memory/chat-memory-entities";
import { enqueueMemoryJob, hasLiveMemoryJob, readJobsForChat } from "@/lib/memory/memory-jobs";
import { resolveExtractionModel } from "@/lib/billing/char-catalog";
import { estimateMessagesTokens } from "@/lib/prompts/tokens";
import { MICRO_PER_USD, quoteFromTokensPriceMicro } from "@/lib/billing/usage-pricing";
import { isManagedSource } from "@/lib/connection/providers";

/**
 * Rough output tokens the extractor emits per message of input. The extractor returns
 * a compact upsert list, not prose, so its output is a small fraction of its input —
 * but it is not zero, and a quote that ignored it would understate the bill.
 */
const OUTPUT_TOKENS_PER_MESSAGE = 12;

export interface BackfillEstimate {
  /** Total messages in the chat. */
  messageCount: number;
  /** How far the extractor has actually got — drives the progress readout. */
  extractedThrough: number;
  /** Messages the backfill would process (0 when there's nothing to do). */
  unprocessed: number;
  /**
   * True when this chat has history memory has never read, and the user could choose
   * to have it read.
   *
   * NOTE this deliberately does NOT reduce to `extractedThrough < messageCount`. An
   * imported chat lands with `extractedThrough = messageCount` ON PURPOSE, so that
   * the user's first reply doesn't drag a thousand messages through the metered
   * extractor. The pointer therefore claims "all processed" while in truth nothing
   * was — so a naive check hides the Build-memory button on precisely the chats it
   * exists for. (It did; the browser pass caught it.) The honest signal is "this chat
   * was imported and its memory has never been built."
   */
  needsBuild: boolean;
  /** Null when we can't price it (BYOK, or an unpriced model) — the UI must say so
   *  rather than render a confident "$0.00". */
  estimatedCostUsd: number | null;
  /** True when the estimate came from a known price, not a guess. */
  priceKnown: boolean;
}

/**
 * Quote the cost of backfilling this chat's memory. Scoped by userId — a chat that
 * isn't this user's simply isn't found.
 *
 * The number is an ESTIMATE and is labelled as one in the UI. It's derived from the
 * same tokenizer the extractor itself uses, but the true cost depends on how the
 * window chunks and whether any chunk escalates to the turn model.
 */
export async function estimateBackfill(
  userId: string,
  chatId: string
): Promise<BackfillEstimate | null> {
  const chat = await readChatById(userId, chatId);
  if (!chat || isPrivateChat(chat)) return null; // a private chat has no memory build to quote

  const total = chat.messages.length;
  const imported = chat.sourceHash !== null;
  const jobs = await readJobsForChat(userId, chatId);
  const built = jobs.some((j) => j.kind === "memory_backfill" && j.status === "done");

  // An imported chat that has never been built has its ENTIRE history unread by
  // memory, regardless of what the pointer says (see the note on `needsBuild`).
  const unprocessed = imported && !built ? total : Math.max(0, total - chat.extractedThrough);
  const nothingToDo = unprocessed === 0 || total === 0;

  const base = {
    messageCount: total,
    extractedThrough: chat.extractedThrough,
    unprocessed,
    needsBuild: !nothingToDo && imported && !built,
  };

  const settings = await readEffectiveSettings(userId);
  if (nothingToDo || !settings.memoryEnabled) {
    return { ...base, needsBuild: false, estimatedCostUsd: null, priceKnown: false };
  }

  // Managed vs BYOK, decided exactly as the extractor itself decides it
  // (memory-extract-on-demand.ts): the dedicated catalog extraction model is only used
  // when the connection is MANAGED. A BYOK backfill runs on the user's own model with
  // their own key, so it costs them at THEIR provider — quoting our branded price at
  // them would be a lie. We say so instead of inventing a figure.
  const managed = isManagedSource(settings.connection.source);
  const model = managed ? await resolveExtractionModel().catch(() => null) : null;
  if (!model) return { ...base, estimatedCostUsd: null, priceKnown: false };

  const window = chat.messages.filter((m) => !m.hidden);
  const promptTokens = estimateMessagesTokens(window, model.id);
  const completionTokens = window.length * OUTPUT_TOKENS_PER_MESSAGE;

  // The BRANDED price off the catalog model — what the user is actually charged.
  // NOT estimateCost(model.id, …): that prices by matching a REAL model name against a
  // substring table, and `model.id` is a branded id ("char-extract"), so it never
  // matches and every managed quote silently degraded to "price unknown".
  const { costMicro } = quoteFromTokensPriceMicro(model.price, promptTokens, completionTokens);

  return { ...base, estimatedCostUsd: costMicro / MICRO_PER_USD, priceKnown: true };
}

export type StartBackfillOutcome =
  | { ok: true }
  | { ok: false; reason: "not_found" | "disabled" | "nothing_to_do" | "insufficient_balance" };

/**
 * Rewind the metered memory pointers and queue the backfill. Idempotent: enqueueing
 * while a backfill is already live is a no-op (the partial unique index on
 * chat_memory_job), so a double-click cannot queue — or bill — the work twice.
 */
export async function startBackfill(userId: string, chatId: string): Promise<StartBackfillOutcome> {
  const chat = await readChatById(userId, chatId);
  if (!chat) return { ok: false, reason: "not_found" };
  if (isPrivateChat(chat)) return { ok: false, reason: "disabled" };
  if (chat.messages.length === 0) return { ok: false, reason: "nothing_to_do" };

  const settings = await readEffectiveSettings(userId);
  if (!settings.memoryEnabled) return { ok: false, reason: "disabled" };
  // Billing audit F5 — before the rollback + rewind below, so a broke user's click
  // neither queues unpaid work nor erases the memory they already have.
  if (!(await canRunMemoryWork(userId, settings))) return { ok: false, reason: "insufficient_balance" };

  // A backfill is already queued/running — this click is a duplicate (a second
  // tab, a refresh race, a raw API call). The ENQUEUE below would no-op anyway
  // (the partial unique index), but the pre-steps would NOT: the rollback+rewind
  // would erase the live run's progress and make it re-extract from scratch —
  // duplicate provider calls the epoch'd refIds correctly refuse to re-bill, so
  // the platform eats them. Answer "queued" (true) without touching anything.
  if (await hasLiveMemoryJob(userId, chatId, "memory_backfill")) return { ok: true };

  // Drop the entities a previous pass extracted, so a re-run rebuilds rather than
  // duplicating. Same contract the edit/truncate rewind paths honour: pinned and
  // user-authored rows survive; only `origin='extracted'` is rolled back.
  await rollbackEntities(userId, chatId, 0).catch((err) =>
    console.warn("[memory-backfill] entity rollback failed:", err)
  );
  await resetMeteredMemory(userId, chatId);
  await enqueueMemoryJob(userId, chatId, "memory_backfill");
  return { ok: true };
}

/**
 * RESUME a parked backfill — the retry after a mid-run failure (provider quota,
 * outage). Unlike startBackfill this touches NOTHING: no rollback, no pointer
 * rewind — the pointer is the cursor, so re-enqueueing continues from exactly
 * where the failed run stopped and bills only the remaining chunks (already-
 * committed chunks are behind the pointer and are never re-read). Idempotent
 * while a job is live, and "nothing_to_do" once the pointer is already at the
 * end (the failure happened after the last chunk committed).
 */
export async function resumeBackfill(userId: string, chatId: string): Promise<StartBackfillOutcome> {
  const chat = await readChatById(userId, chatId);
  if (!chat) return { ok: false, reason: "not_found" };
  if (isPrivateChat(chat)) return { ok: false, reason: "disabled" };

  const settings = await readEffectiveSettings(userId);
  if (!settings.memoryEnabled) return { ok: false, reason: "disabled" };
  if (!(await canRunMemoryWork(userId, settings))) return { ok: false, reason: "insufficient_balance" };

  if (await hasLiveMemoryJob(userId, chatId, "memory_backfill")) return { ok: true };
  if (chat.extractedThrough >= chat.messages.length) return { ok: false, reason: "nothing_to_do" };

  await enqueueMemoryJob(userId, chatId, "memory_backfill");
  return { ok: true };
}
