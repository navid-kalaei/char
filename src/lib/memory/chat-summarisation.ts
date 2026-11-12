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

import { isPrivateChat } from "@/lib/chat/private-chat";
import { setSummary, type ChatMessage, type ChatSession } from "@/lib/chat/chats";
import { type CharModel, resolveSummaryModel } from "@/lib/billing/char-catalog";
import {
  type ContextBudget,
  MIN_TOKEN_BLOCK,
  SUMMARY_MAX_TOKENS,
  splitElastic,
} from "@/lib/prompts/context-budget";
import { countTokens } from "@/lib/prompts/tokenizer";
import { takeSliceWithinBudget } from "@/lib/prompts/token-clamp";
import { cogsFromQuote, debit as debitWallet } from "@/lib/billing/wallet";
import type { AppSettings } from "@/lib/settings/settings";
import { summariseSlice, summaryAttemptFailed, type SummariseResult } from "@/lib/memory/summariser";
import { logUpstreamError } from "@/lib/inference/upstream-error";
import { recordUsage } from "@/lib/billing/usage-log";
import { MANAGED_SOURCE } from "@/lib/connection/providers";
import {
  estimateCost,
  quoteBaseCostMicro,
  MICRO_PER_USD,
} from "@/lib/billing/usage-pricing";
import { managedChargeMicro } from "@/lib/billing/cost-plus";
import { CHARGE_BASIS_KEY } from "@/lib/billing/margin-sql";
import { traceGeneration } from "@/lib/prompts/platform";

export interface SummariseArgs {
  userId: string;
  /** The live chat session — mutated in place (summary + summarisedThrough). */
  chat: ChatSession;
  /** The history the prompt is composed against (post-swipe-slice). */
  history: ChatMessage[];
  settings: AppSettings;
  characterName: string;
  characterId: string;
  /** The resolved name the summariser calls the user — persona name, else the
   *  account first name, else "you". Resolved ONCE by the caller via
   *  `resolveUserName` (prompts/speaker-names.ts); never re-derived here. */
  userName: string;
  /** Resolved catalog model for a managed turn; null for BYOK. */
  charModel: CharModel | null;
  /** P0 budget for the CURRENT model: keep-recent and the summary length cap
   * are derived from it (memory doc §3.1 step 4), not fixed counts. Omit to use
   * the legacy summaryThreshold/summaryKeepRecent counts. */
  budget?: ContextBudget;
  /** Active model id for the tokenizer (budget-driven keep-recent counting). */
  model?: string;
  /** Per-chat-turn flow trace id (minted by the route) — the summary nests
   *  under the turn's tree in Langfuse. See `TaskRunTrace.flowId`. */
  flowId?: string;
  /** Dry-run previews never summarise (no mutation, no billing). */
  dryRun: boolean;
  /** Test seam: forwarded to summariseSlice as its provider timeout. Lets a test
   *  drive the hung-provider degrade path in seconds instead of 60s. No
   *  production caller passes it. */
  providerTimeoutMs?: number;
  /**
   * Audit S1 — the dedicated summary model to run BEFORE escalating to `charModel`
   * (the turn model) on a refusal. When OMITTED (undefined) it is resolved from the
   * catalog for managed chats (`resolveSummaryModel`) and defaults to the turn model
   * when unpinned — which is the shipped behavior. Pass `null` to force "no dedicated
   * summariser" (summarise on the turn model, no escalation); tests use this to stay
   * off the real catalog. Mirrors `MaybeExtractArgs.extractionModel`.
   */
  summaryModel?: CharModel | null;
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

/** Prompt scaffolding around the transcript: the task header, the summariser persona,
 *  the length rule, and the block labels (see summariser.ts). A reserve, not a
 *  measurement — it only has to be generous enough that the transcript we size against
 *  it cannot push the call over the window. */
const SUMMARY_PROMPT_OVERHEAD_TOKENS = 200;

/**
 * How many transcript tokens one summariser call may fold in: the model's input budget
 * minus what the call itself must spend — the summary it will WRITE (output), the prior
 * summary it carries in, the instruction template, and the scaffolding.
 *
 * Only the OUTPUT was ever bounded. This is the input side (§11.22): without it, an
 * over-budget slice is a call that cannot succeed, and (because the pointer only moves
 * on success) it is retried identically on every subsequent turn.
 */
export function summaryInputBudget(
  budget: ContextBudget,
  promptTemplate: string,
  previousSummary: string,
  model: string | undefined
): number {
  const reserved =
    SUMMARY_MAX_TOKENS + // the summary it writes
    countTokens(promptTemplate, model) +
    countTokens(previousSummary, model) +
    SUMMARY_PROMPT_OVERHEAD_TOKENS;
  return Math.max(MIN_TOKEN_BLOCK, budget.inputBudget - reserved);
}

/**
 * Refresh the rolling summary if the verbatim window has grown past the
 * threshold. Mutates `chat.summary` / `chat.summarisedThrough` in place on
 * success. Mirrors the route's original inline logic exactly.
 */
export async function maybeSummarise(args: SummariseArgs): Promise<void> {
  const { userId, chat, history, settings, characterName, characterId, charModel, budget, dryRun } = args;
  // Private chat: never summarised (a summary is derived plaintext, §5.3).
  if (dryRun || !settings.summaryEnabled || isPrivateChat(chat)) return;

  const total = history.length;
  // Budget-driven keep-recent (P0): keep turns that fit historyBudget; summarise
  // the rest. Falls back to the fixed keepRecent/threshold counts without a budget.
  const keepFrom = budget
    ? budgetKeepFrom(history, chat.summarisedThrough, budget, args.model)
    : Math.max(chat.summarisedThrough, total - settings.summaryKeepRecent);
  if (!budget && total - chat.summarisedThrough <= settings.summaryThreshold) return;
  if (keepFrom <= chat.summarisedThrough) return;

  // === Bound the summariser's INPUT (§11.22). ================================
  // Only the summariser's OUTPUT was ever budgeted (`summaryBudgetTokens`); the
  // transcript it folds in was rendered WHOLE, however big the backlog. That is fine
  // turn-to-turn — the pointer advances, so each refresh sees a handful of new
  // messages — but the pointer RESETS to 0 whenever a message inside the summarised
  // range is edited or truncated (chats.ts invalidateDerivedFrom). On a long chat that
  // hands one call the entire history: measured, a 300-message chat on an 8k model
  // produces a 19,661-token call against a 7,424-token budget. It hard-errors, the
  // failure is swallowed (summarising is best-effort), and the SAME doomed slice is
  // retried every single turn — the chat's summary is dead for good.
  //
  // So: take the longest prefix that FITS, fold it, and advance the pointer to what we
  // actually folded (not to keepFrom). A backlog then DRAINS over successive turns —
  // one call per turn, exactly as before, no billing surprise — instead of stalling
  // forever. A lone message bigger than the whole budget is clamped so the pointer can
  // still move (takeSliceWithinBudget guarantees progress).
  const foldable = budget
    ? takeSliceWithinBudget(
        history,
        chat.summarisedThrough,
        keepFrom,
        summaryInputBudget(budget, settings.summaryPrompt, chat.summary, args.model),
        args.model
      )
    : {
        end: keepFrom,
        // Hidden messages are excluded from the prompt — keep them out of the
        // summary too, or their content would leak back in through it.
        messages: history.slice(chat.summarisedThrough, keepFrom).filter((m) => !m.hidden),
        trimmed: 0,
        partial: false,
      };
  const slice = foldable.messages;
  const foldTo = foldable.end;
  if (slice.length === 0 || foldTo <= chat.summarisedThrough) return;
  if (foldable.partial) {
    console.warn(
      `[memory] summary backlog draining: folding ${chat.summarisedThrough}→${foldTo} of ${keepFrom} ` +
        `(${keepFrom - foldTo} messages remain, next turn resumes) chat=${chat.id}`
    );
  }
  if (foldable.trimmed > 0) {
    console.warn(
      `[memory] summary slice clamped: a single message exceeded the input budget ` +
        `(${foldable.trimmed} tokens trimmed) chat=${chat.id}`
    );
  }

  // === Audit S1 — the summary model router (mirrors entity-extraction's). =====
  // Managed: a dedicated cheap catalog summariser by default (the TURN model when
  // unpinned — the shipped no-op), escalating to the permissive turn model on a
  // refusal. BYOK: the admin `summaryModel` override by default, escalating to the
  // user's own turn model. The escalation target is null when it would equal the
  // primary (nothing to escalate to). Tests inject `summaryModel` (incl. null) to
  // stay off the real catalog.
  interface Target {
    charModel: CharModel | null;
    modelId: string;
  }
  let primary: Target;
  let escalationTarget: Target | null;
  if (charModel) {
    const dedicated =
      args.summaryModel !== undefined ? args.summaryModel : await resolveSummaryModel().catch(() => null);
    const primaryModel = dedicated ?? charModel;
    primary = { charModel: primaryModel, modelId: primaryModel.id };
    escalationTarget =
      dedicated && dedicated.id !== charModel.id ? { charModel, modelId: charModel.id } : null;
  } else {
    const primaryId = settings.summaryModel || settings.connection.model;
    primary = { charModel: null, modelId: primaryId };
    escalationTarget =
      primaryId !== settings.connection.model ? { charModel: null, modelId: settings.connection.model } : null;
  }

  // KNOWN CEILING: `budget` was derived from the TURN model, so a pinned summary
  // model with a SMALLER context window could be handed an over-window slice — the
  // clamp extraction does (`extractWindow` = min(turn, extractor)) is not built here
  // because the pin ships UNSET, making primary === the turn model. Add the same
  // min-clamp before pinning anything with a tighter window than the chat models.
  const runSummary = (target: Target): Promise<SummariseResult> =>
    summariseSlice({
      userId,
      characterName,
      userName: args.userName,
      promptTemplate: settings.summaryPrompt,
      persona: settings.summaryPersona,
      previousSummary: chat.summary,
      messages: slice,
      connection: settings.connection,
      model: target.charModel ? undefined : target.modelId,
      charModel: target.charModel ?? undefined,
      summaryBudgetTokens: budget ? splitElastic(budget, 0).summary : undefined,
      providerTimeoutMs: args.providerTimeoutMs,
    });

  /** Record ONE summary call's usage row, trace and (managed) wallet debit. */
  const meterCall = (target: Target, summary: SummariseResult, refId: string): void => {
    // Usage-log model + provider: a catalog call records the BRANDED model id
    // under provider "char" (so admin breakdowns group by branded model);
    // BYOK records the real source/model. The real backend model only
    // matters for char's COGS, captured on the ledger base cost below.
    const sumModel = target.modelId;
    // Record the summariser inference (fire-and-forget, best-effort).
    // Prefer the provider's own billed cost (OpenRouter) over the estimate.
    const sumCost =
      summary.costUsd != null
        ? { costUsd: summary.costUsd, priceKnown: true }
        : estimateCost(sumModel, summary.promptTokens, summary.completionTokens);
    void recordUsage({
      // Metered to the user alongside the chat turn (co-gated spend).
      metered: true,
      userId,
      kind: "summary",
      provider: target.charModel ? MANAGED_SOURCE : settings.connection.source,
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
    traceGeneration({
      private: isPrivateChat(chat),
      userId,
      task: "chat_summary",
      model: sumModel,
      input: summary.promptText,
      output: summary.text,
      sessionId: `chat:${chat.id}`,
      flowId: args.flowId,
      flowName: "chat_turn",
      costMicro: Math.round(sumCost.costUsd * MICRO_PER_USD),
      metadata: { chatId: chat.id, characterId, foldTo, escalated: refId.endsWith(":x") },
    });
    // Managed: debit the wallet for the summary too (not gated — it rides
    // along with the turn the user already passed the gate for). The charge
    // is the BRANDED price × tokens (decision A/B: all-in, no commission);
    // base cost = char's REAL backend spend, for margin. Idempotent on the
    // (chat, summarisedThrough) point so a retry can't double-charge.
    const usedModel = target.charModel;
    if (usedModel) {
      const charge = managedChargeMicro({
        providerCostUsd: summary.costUsd ?? null,
        price: usedModel.price,
        promptTokens: summary.promptTokens,
        completionTokens: summary.completionTokens,
        model: usedModel.id,
        scope: "summary",
      });
      const sumMicro = charge.costMicro;
      const realModel = usedModel.backends[0]?.model ?? usedModel.id;
      // Item 11 — base COGS prefers provider-reported → catalog backend cost →
      // segment-safe table. Summariser doesn't track failover, so attribute to the
      // primary backend (same as `realModel`).
      const sumBase = quoteBaseCostMicro({
        providerCostUsd: summary.costUsd ?? null,
        backendCost: usedModel.backends[0]?.cost ?? null,
        realModel,
        promptTokens: summary.promptTokens,
        completionTokens: summary.completionTokens,
      });
      void debitWallet({
        userId,
        amountMicro: sumMicro,
        source: "summary",
        // Keyed on the point we ACTUALLY folded to. It used to key on keepFrom — which,
        // now that a backlog drains across several turns, would be the SAME value on each
        // drain turn, so the second and later chunks would look like a duplicate debit and
        // silently go unbilled. foldTo is distinct per chunk and still idempotent per point.
        refId,
        cogs: cogsFromQuote(sumBase.costMicro, sumBase.priceKnown),
        meta: {
          kind: "summary",
          model: usedModel.id,
          realModel,
          characterId,
          commissionPercent: 0,
          [CHARGE_BASIS_KEY]: charge.basis,
        },
        // Reserve-less + small + idempotent on (source, refId), so a lost
        // debit is a bounded leak (no sweep). Surface it (GlitchTip) rather
        // than swallow, so a persistent failure is visible.
      }).catch((e) => logUpstreamError("billing/summary-debit", null, e));
    }
  };

  try {
    // The committed call is metered on the UNCHANGED refId (`<chatId>:<foldTo>`),
    // so billing idempotency per fold point is exactly what it was before the router.
    const refId = `${chat.id}:${foldTo}`;
    let summary = await runSummary(primary);
    let committedTarget = primary;
    let escalated: { target: Target; result: SummariseResult } | null = null;

    if (summaryAttemptFailed(summary) && escalationTarget) {
      const retry = await runSummary(escalationTarget);
      if (!summaryAttemptFailed(retry)) {
        escalated = { target: primary, result: summary };
        summary = retry;
        committedTarget = escalationTarget;
      } else {
        summary = retry; // escalation also failed → the hold branch below
      }
    }

    // A refused / empty attempt must NOT be committed: writing it ERASED the
    // running summary (setSummary with "") and advanced the pointer past a slice
    // that was never actually summarised. Hold both; the next turn retries the
    // same window. Nothing to bill — the call produced no value.
    if (summaryAttemptFailed(summary)) {
      console.warn(
        `[memory] summary attempt produced no usable text (finish=${summary.finishReason}); ` +
          `holding the pointer at ${chat.summarisedThrough} chat=${chat.id}`
      );
      return;
    }

    await setSummary(userId, chat.id, summary.text, foldTo);
    chat.summary = summary.text;
    chat.summarisedThrough = foldTo;

    meterCall(committedTarget, summary, refId);
    // A refused primary is a CONFIRMED zero-value call: the platform absorbs it as
    // COGS rather than billing the user (same rule as extraction's Concern 7
    // refund-on-detected-refusal). Anything else that merely came back empty is
    // still metered, on a distinct `:x` refId so it can't collide with the winner.
    if (escalated && escalated.result.finishReason !== "content_filter") {
      meterCall(escalated.target, escalated.result, `${refId}:x`);
    }
  } catch (err) {
    console.warn("Summariser failed; carrying on without summary refresh", err);
  }
}
