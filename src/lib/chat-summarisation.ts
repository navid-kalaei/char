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
import { type ContextBudget, splitElastic } from "./context-budget";
import { countTokens } from "./tokenizer";
import { debit as debitWallet } from "./billing/wallet";
import type { AppSettings } from "./settings";
import { summariseSlice } from "./summariser";
import { logUpstreamError } from "./upstream-error";
import { recordUsage } from "./usage-log";
import { MANAGED_SOURCE } from "./providers";
import {
  estimateCost,
  quoteBaseCostMicro,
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
  /** P0 budget for the CURRENT model: keep-recent and the summary length cap
   * are derived from it (memory doc §3.1 step 4), not fixed counts. Omit to use
   * the legacy summaryThreshold/summaryKeepRecent counts. */
  budget?: ContextBudget;
  /** Active model id for the tokenizer (budget-driven keep-recent counting). */
  model?: string;
  /** Dry-run previews never summarise (no mutation, no billing). */
  dryRun: boolean;
}

/** How many newest turns stay verbatim under the budget: keep turns from the end
 * until their tokens exceed historyBudget; the rest are folded into the summary.
 * Bounded to [2, total-2] so there's always something to summarise and to keep.
 * Exported so the combined memory pass (Concern 6) advances `summarisedThrough`
 * to the SAME boundary the standalone summariser would, preserving its verbatim
 * tail (the summary never swallows the most-recent turns). */
export function budgetKeepFrom(
  history: ChatMessage[],
  summarisedThrough: number,
  budget: ContextBudget,
  model: string | undefined
): number {
  const { history: historyBudget } = splitElastic(budget, 0);
  let spent = 0;
  let kept = 0;
  for (let i = history.length - 1; i >= summarisedThrough; i--) {
    const msg = history[i];
    if (!msg || msg.hidden) continue;
    const cost = countTokens(msg.content, model) + 4;
    if (kept >= 2 && spent + cost > historyBudget) break;
    spent += cost;
    kept++;
  }
  return Math.min(history.length - 2, Math.max(summarisedThrough, history.length - kept));
}

/**
 * Refresh the rolling summary if the verbatim window has grown past the
 * threshold. Mutates `chat.summary` / `chat.summarisedThrough` in place on
 * success. Mirrors the route's original inline logic exactly.
 */
export async function maybeSummarise(args: SummariseArgs): Promise<void> {
  const { userId, chat, history, settings, characterName, characterId, charModel, budget, dryRun } = args;
  if (dryRun || !settings.summaryEnabled) return;

  const total = history.length;
  // Budget-driven keep-recent (P0): keep turns that fit historyBudget; summarise
  // the rest. Falls back to the fixed keepRecent/threshold counts without a budget.
  const keepFrom = budget
    ? budgetKeepFrom(history, chat.summarisedThrough, budget, args.model)
    : Math.max(chat.summarisedThrough, total - settings.summaryKeepRecent);
  if (!budget && total - chat.summarisedThrough <= settings.summaryThreshold) return;
  if (keepFrom <= chat.summarisedThrough) return;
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
      persona: settings.summaryPersona,
      previousSummary: chat.summary,
      messages: slice,
      connection: settings.connection,
      model: settings.summaryModel || undefined,
      charModel: charModel ?? undefined,
      summaryBudgetTokens: budget ? splitElastic(budget, 0).summary : undefined,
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
      provider: charModel ? MANAGED_SOURCE : settings.connection.source,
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
      // Item 11 — base COGS prefers provider-reported → catalog backend cost →
      // segment-safe table. Summariser doesn't track failover, so attribute to the
      // primary backend (same as `realModel`).
      const sumBase = quoteBaseCostMicro({
        providerCostUsd: summary.costUsd ?? null,
        backendCost: charModel.backends[0]?.cost ?? null,
        realModel,
        promptTokens: summary.promptTokens,
        completionTokens: summary.completionTokens,
      });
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
          baseCostMicro: sumBase.costMicro,
          baseCostEstimated: !sumBase.priceKnown,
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
