// Rolling-summary refresh for a chat turn — the orchestration of "the chat grew
// past the threshold, fold the older slice into the running summary."
//
// Lifted verbatim (behavior-preserving) out of src/app/api/chat/route.ts's
// inline summarisation block. The actual LLM call lives in ./summariser; this
// owns the per-turn POLICY: the threshold/keep-recent window, the hidden-message
// exclusion, persisting the summary, the usage-log record, and the managed
// summary debit (idempotent on the (chat, summarisedThrough) point).
//
// Best-effort: any failure is swallowed (logged) and the turn proceeds without a
// summary refresh — exactly as the inline block did. The debit is fire-and-forget
// and idempotent, so a lost one is a bounded leak surfaced (not swallowed).

import { setSummary, type ChatMessage, type ChatSession } from "./chats";
import { type CharModel } from "./billing/char-catalog";
import { debit as debitWallet } from "./billing/wallet";
import type { AppSettings } from "./settings";
import { summariseSlice } from "./summariser";
import { logUpstreamError } from "./upstream-error";
import { recordUsage } from "./usage-log";
import {
  estimateCost,
  quoteFromProviderCostMicro,
  quoteFromTokensMicro,
  quoteFromTokensPriceMicro,
} from "./usage-pricing";

export interface SummariseArgs {
  userId: string;
  /** The live chat session — mutated in place (summary + summarisedThrough). */
  chat: ChatSession;
  /** The history the prompt is composed against (post-swipe-slice). */
  history: ChatMessage[];
  settings: AppSettings;
  characterName: string;
  characterId: string;
  /** Active persona name, if any (first choice for the summariser's userName). */
  personaName?: string;
  /** Request-body userName fallback (body.userName). */
  userNameFallback?: string;
  /** Resolved catalog model for a managed turn; null for BYOK. */
  charModel: CharModel | null;
  /** Dry-run previews never summarise (no mutation, no billing). */
  dryRun: boolean;
}

/**
 * Refresh the rolling summary if the verbatim window has grown past the
 * threshold. Mutates `chat.summary` / `chat.summarisedThrough` in place on
 * success. Mirrors the route's original inline logic exactly.
 */
export async function maybeSummarise(args: SummariseArgs): Promise<void> {
  const { userId, chat, history, settings, characterName, characterId, charModel, dryRun } = args;
  if (
    dryRun ||
    !settings.summaryEnabled ||
    history.length - chat.summarisedThrough <= settings.summaryThreshold
  ) {
    return;
  }

  const total = history.length;
  const keepFrom = Math.max(chat.summarisedThrough, total - settings.summaryKeepRecent);
  // Hidden messages are excluded from the prompt — keep them out of the
  // summary too, or their content would leak back in through it.
  const slice = history
    .slice(chat.summarisedThrough, keepFrom)
    .filter((m) => !m.hidden);
  if (slice.length === 0) return;

  try {
    const summary = await summariseSlice({
      userId,
      characterName,
      userName: args.personaName ?? args.userNameFallback ?? "User",
      promptTemplate: settings.summaryPrompt,
      previousSummary: chat.summary,
      messages: slice,
      connection: settings.connection,
      model: settings.summaryModel || undefined,
      charModel: charModel ?? undefined,
    });
    await setSummary(userId, chat.id, summary.text, keepFrom);
    chat.summary = summary.text;
    chat.summarisedThrough = keepFrom;

    // Usage-log model + provider: a catalog turn records the BRANDED model id
    // under provider "char" (so admin breakdowns group by branded model);
    // BYOK records the real source/model. The real backend model only
    // matters for char's COGS, captured on the ledger base cost below.
    const sumModel = charModel ? charModel.id : settings.summaryModel || settings.connection.model;
    // Record the summariser inference (fire-and-forget, best-effort).
    // Prefer the provider's own billed cost (OpenRouter) over the estimate.
    const sumCost =
      summary.costUsd != null
        ? { costUsd: summary.costUsd, priceKnown: true }
        : estimateCost(sumModel, summary.promptTokens, summary.completionTokens);
    void recordUsage({
      userId,
      kind: "summary",
      provider: charModel ? "char" : settings.connection.source,
      model: sumModel,
      chatId: chat.id,
      characterId,
      characterName,
      promptTokens: summary.promptTokens,
      completionTokens: summary.completionTokens,
      tokenSource: summary.tokenSource,
      costUsd: sumCost.costUsd,
      priceKnown: sumCost.priceKnown,
    });
    // Managed: debit the wallet for the summary too (not gated — it rides
    // along with the turn the user already passed the gate for). The charge
    // is the BRANDED price × tokens (decision A/B: all-in, no commission);
    // base cost = char's REAL backend spend, for margin. Idempotent on the
    // (chat, summarisedThrough) point so a retry can't double-charge.
    if (charModel) {
      const sumMicro = quoteFromTokensPriceMicro(
        charModel.price,
        summary.promptTokens,
        summary.completionTokens
      ).costMicro;
      const realModel = charModel.backends[0]?.model ?? charModel.id;
      const sumBaseMicro =
        summary.costUsd != null
          ? quoteFromProviderCostMicro(summary.costUsd, 0).costMicro
          : quoteFromTokensMicro(realModel, summary.promptTokens, summary.completionTokens, 0)
              .costMicro;
      void debitWallet({
        userId,
        amountMicro: sumMicro,
        source: "summary",
        refId: `${chat.id}:${keepFrom}`,
        meta: {
          kind: "summary",
          model: charModel.id,
          realModel,
          characterId,
          baseCostMicro: sumBaseMicro,
          commissionPercent: 0,
        },
        // Reserve-less + small + idempotent on (source, refId), so a lost
        // debit is a bounded leak (no sweep). Surface it (GlitchTip) rather
        // than swallow, so a persistent failure is visible.
      }).catch((e) => logUpstreamError("billing/summary-debit", null, e));
    }
  } catch (err) {
    console.warn("Summariser failed; carrying on without summary refresh", err);
  }
}
