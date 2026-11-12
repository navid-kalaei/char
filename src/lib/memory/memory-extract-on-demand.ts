import { isPrivateChat } from "@/lib/chat/private-chat";
import { readChatById } from "@/lib/chat/chats";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getCharacterById } from "@/lib/characters/characters";
import { getActivePersona } from "@/lib/personas/personas";
import { accountDisplayName } from "@/lib/auth/current-user";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { resolveCatalogModel, catalogTokenizerId, type CharModel } from "@/lib/billing/char-catalog";
import { getModelCapabilities } from "@/lib/connection/model-capabilities";
import { resolveContextWindow, computeContextBudget } from "@/lib/prompts/context-budget";
import { resolveReplyCap } from "@/lib/billing/reply-cap";
import { preloadTokenizer, isExactTokenizer } from "@/lib/prompts/tokenizer";
import { maybeExtractEntities, type ExtractionPassOutcome } from "@/lib/entity-extraction";
import { isManagedSource } from "@/lib/connection/providers";
import { canRunMemoryWork } from "@/lib/prompts/entitlement";
import { checkRateLimit, type RateResult } from "@/lib/rate-limit";

// On-demand "Update memory now" (3.4). The per-turn extraction runs inside the
// chat route where the turn model + context budget are already resolved; this is
// the standalone path for the Memory drawer button, so it re-assembles the same
// context (chat, settings, character/persona, the turn model, the input budget)
// off the reply critical path and runs ONE forced pass (`manual: true`) over the
// unprocessed window — bypassing the cadence gate and the circuit-breaker.
//
// Identity comes only from the caller's `userId` (the route's `withUser`); every
// loader re-resolves under it, so this can never reach another user's chat.

export type ManualExtractionOutcome =
  | { ok: true; pass: ExtractionPassOutcome }
  | { ok: false; reason: "not_found" | "disabled" | "insufficient_balance" };

/** The 402 copy both manual memory routes (extract, backfill) return. */
export const MEMORY_NO_CREDIT_MESSAGE = "You’re out of credit. Add funds to update this chat’s memory.";

// Billing audit F5 — the manual memory routes share ONE budget (a backfill and an
// "Update now" are the same work: forced extraction passes). The wallet gate is the
// cost bound; this is the abuse brake. Fail-OPEN on purpose (not in FAIL_CLOSED):
// every managed pass is metered to the user, and the limiter shares the wallet's
// Postgres, so "limiter down" also fails the balance read rather than waving a free
// call through.
const MEMORY_RATE_PER_MIN = 6;
const MEMORY_RATE_PER_DAY = 120;

/** Record-and-check one manual memory action (extract or backfill) for `userId`. */
export function checkMemoryRateLimit(userId: string): Promise<RateResult> {
  return checkRateLimit({ bucket: "memory_manual", subject: userId, perMin: MEMORY_RATE_PER_MIN, perDay: MEMORY_RATE_PER_DAY });
}

/**
 * Run a single user-initiated extraction pass over `chatId`'s unprocessed window.
 * Best-effort like the auto pass (maybeExtractEntities never throws); returns a
 * discriminated outcome so the route can map it to a status. Does NOT itself read
 * the resulting memory — the caller re-reads `memoryView` for the fresh state.
 */
export async function runManualExtraction(
  userId: string,
  chatId: string,
  opts: { sliceTokensCap?: number } = {}
): Promise<ManualExtractionOutcome> {
  const chat = await readChatById(userId, chatId);
  if (!chat) return { ok: false, reason: "not_found" };
  // A private chat has no memory tier — same answer as memory switched off.
  if (isPrivateChat(chat)) return { ok: false, reason: "disabled" };

  const settings = await readEffectiveSettings(userId);
  // memoryEnabled gates the whole tier — a disabled chat never extracts, even on
  // demand. Surfaced to the caller so the button can explain itself.
  if (!settings.memoryEnabled) return { ok: false, reason: "disabled" };
  // Billing audit F5 — refuse BEFORE any provider call. Also the backfill job's
  // per-lease gate, so a queued build stops when the wallet runs dry.
  if (!(await canRunMemoryWork(userId, settings))) return { ok: false, reason: "insufficient_balance" };

  // The character identity is the lineage.
  const characterId = chat.lineageId;
  const [character, persona] = await Promise.all([
    getCharacterById(userId, characterId),
    getActivePersona(userId),
  ]);

  // Managed vs BYOK, resolved server-side exactly as the chat route does: the
  // turn model is a catalog CharModel only for the "char" source.
  const charModel: CharModel | null =
    isManagedSource(settings.connection.source)
      ? await resolveCatalogModel(settings.connection.model)
      : null;

  // Model-capability-aware input budget (memory doc §3.1) — the same derivation
  // the chat route feeds maybeExtractEntities, so chunking + the output cap size
  // against the real context window of the model about to be called. Item 13 SITE
  // B — managed turns resolve the real tokenizer from the catalog (the branded id
  // no sniffer recognises); BYOK → null → name-sniff the connection model.
  const turnTokenizerId = charModel ? catalogTokenizerId(charModel) : null;
  await preloadTokenizer(settings.connection.model, turnTokenizerId);
  const byokCaps = charModel
    ? null
    : await getModelCapabilities(settings.connection.source, settings.connection.model);
  const detected = charModel?.contextWindow ?? byokCaps?.contextWindow ?? null;
  const contextWindow = resolveContextWindow({
    detected,
    override: settings.connection.contextWindowOverride,
    fallback: settings.maxContextTokens,
  });
  const contextBudget = computeContextBudget({
    contextWindow,
    maxOutput: charModel?.contextWindow ?? byokCaps?.maxOutput ?? contextWindow,
    targetReply: resolveReplyCap({
      userMaxTokens: settings.connection.maxTokens,
      chatOverride: chat.replyTokensOverride,
      maxContextTokens: settings.maxContextTokens,
      modelMaxOutput: byokCaps?.maxOutput ?? null,
      charModel,
    }).visible,
    reasoningReserveMultiplier: charModel?.reasoningReserveMultiplier ?? 1,
    exactTokenizer: isExactTokenizer(settings.connection.model, turnTokenizerId),
  });

  const pass = await maybeExtractEntities({
    userId,
    chat,
    history: chat.messages,
    settings,
    characterName: character?.name ?? "Character",
    characterId,
    userName: resolveUserName(persona?.name, await accountDisplayName(userId)),
    charModel,
    budget: contextBudget,
    model: settings.connection.model,
    dryRun: false,
    manual: true,
    sliceTokensCap: opts.sliceTokensCap,
  });

  return { ok: true, pass };
}
