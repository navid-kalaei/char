// Per-turn wallet orchestration for managed (Char-catalog) chat — the money
// half of api/chat/route.ts, lifted verbatim (behavior-preserving).
//
// Two seams:
//   • reserveTurn   — the pre-flight gate: estimate the turn's MAX cost and hold
//                     it; block the request if credit can't cover the ceiling.
//   • settleMeteredTurn — after the stream finishes: settle the ACTUAL cost and
//                     release the unused hold, or release the whole hold when
//                     there was no billable output.
//
// Both are no-ops for BYOK (no reserveId / not managed). The wallet primitives
// (reserve/settle/release) live in ./billing/wallet; this owns the per-turn
// pricing + ordering POLICY. It returns plain data (no next/server coupling) so
// the route builds the HTTP response and the helpers stay unit-testable.
//
// Load-bearing invariants (do NOT regress): reserve the BRANDED max, settle the
// ACTUAL; settle is idempotent on reserveId; recordSettleInputs is the durable
// anchor and is AWAITED before the fire-and-forget settleTurn, so a lost settle
// is finished exactly by reconcileUnsettledReserves.

import { type CharModel } from "./billing/char-catalog";
import { maybeNotifyLowBalance } from "./billing/notify";
import {
  recordSettleInputs,
  releaseReserve,
  reserveForTurn,
  settleTurn,
} from "./billing/wallet";
import { type StMessage } from "./connection";
import { estimateMessagesTokens } from "./tokens";
import {
  quoteFromProviderCostMicro,
  quoteFromTokensMicro,
  quoteFromTokensPriceMicro,
  quoteMaxFromPriceMicro,
} from "./usage-pricing";

export interface ReserveTurnArgs {
  userId: string;
  /** Resolved catalog model for a managed turn; null for BYOK. */
  charModel: CharModel | null;
  /** Whether this turn is managed (charModel !== null). */
  isManaged: boolean;
  /** The composed prompt messages (for the prompt-token estimate). */
  messages: StMessage[];
  /** Active connection model id (for the token estimate + reserve metadata). */
  model: string;
  /** Completion cap (clamped to the context budget). */
  effMaxTokens: number;
  chatId: string;
}

export type ReserveTurnResult =
  | { ok: true; reserveId: string | null }
  | { ok: false; requiredMicro: number; availableMicro: number };

/**
 * Pre-flight reserve gate (managed inference only). Estimate the turn's MAXIMUM
 * possible cost at the BRANDED all-in price and hold it; block if available
 * credit can't cover the ceiling. BYOK / unmanaged turns return ok with a null
 * reserveId (nothing held).
 */
export async function reserveTurn(args: ReserveTurnArgs): Promise<ReserveTurnResult> {
  const { userId, charModel, isManaged, messages, model, effMaxTokens, chatId } = args;
  if (!(isManaged && charModel)) return { ok: true, reserveId: null };

  const promptTokens = estimateMessagesTokens(messages, model);
  // Reserve the MAXIMUM at the BRANDED all-in price (decision A/B: the user
  // pays the catalog price regardless of which backend serves, so the hold is
  // backend-independent). priceKnown is always true — the admin set the price.
  const maxQuote = quoteMaxFromPriceMicro(charModel.price, promptTokens, effMaxTokens);
  const reservation = await reserveForTurn({
    userId,
    maxCostMicro: maxQuote.costMicro,
    priceKnown: maxQuote.priceKnown,
    model,
    chatId,
  });
  if (!reservation.ok) {
    return {
      ok: false,
      requiredMicro: reservation.requiredMicro,
      availableMicro: reservation.availableMicro,
    };
  }
  return { ok: true, reserveId: reservation.reserveId };
}

export interface SettleMeteredTurnArgs {
  userId: string;
  charModel: CharModel | null;
  isManaged: boolean;
  reserveId: string | null;
  /** Whether the turn produced billable output (a non-empty cleaned reply). */
  billable: boolean;
  promptTokens: number;
  completionTokens: number;
  /** Provider's own billed cost in USD, if reported; null → estimate from tokens. */
  providerCostUsd: number | null;
  /** Which catalog backend served (after failover) — for COGS attribution. */
  servedBackend: { model: string; credential: string } | null;
  chatId: string;
  characterId: string;
}

/**
 * Settle (or release) the managed reserve after the stream finishes. With
 * billable output: settle the ACTUAL branded cost, release the unused hold,
 * persist the durable anchor first. Without billable output: release the whole
 * hold. No-op for BYOK / unmanaged. Fire-and-forget settle (errors swallowed +
 * logged) — the route never awaits the user-visible effect of this.
 */
export async function settleMeteredTurn(args: SettleMeteredTurnArgs): Promise<void> {
  const { userId, charModel, isManaged, reserveId, billable } = args;
  if (billable) {
    // Managed: settle the reserve — debit the ACTUAL cost, release the unused
    // hold. Idempotent on reserveId. Charge = BRANDED all-in price × tokens
    // (decision A/B), independent of which backend served; base cost = char's
    // REAL backend spend, so per-turn margin = actual − base stays exact.
    if (charModel && reserveId) {
      const actualMicro = quoteFromTokensPriceMicro(
        charModel.price,
        args.promptTokens,
        args.completionTokens
      ).costMicro;
      const realModel = args.servedBackend?.model ?? charModel.backends[0]?.model ?? charModel.id;
      const baseMicro =
        args.providerCostUsd != null
          ? quoteFromProviderCostMicro(args.providerCostUsd, 0).costMicro
          : quoteFromTokensMicro(realModel, args.promptTokens, args.completionTokens, 0).costMicro;
      const settleMeta = {
        model: charModel.id,
        realModel,
        credential: args.servedBackend?.credential ?? null,
        chatId: args.chatId,
        characterId: args.characterId,
        baseCostMicro: baseMicro,
        commissionPercent: 0,
      };
      // Durable settle anchor FIRST (awaited): persist the actual charge +
      // meta onto the reserve row so a failed/lost debit below can be
      // finished exactly by reconcileUnsettledReserves. Best-effort — if even
      // this write fails the sweep falls back to releasing the un-metered hold.
      await recordSettleInputs({
        userId,
        reserveId,
        actualCostMicro: actualMicro,
        meta: settleMeta,
      }).catch((e) => console.warn("[billing] settle-anchor write failed (swallowed):", e));
      void settleTurn({
        userId,
        reserveId,
        actualCostMicro: actualMicro,
        meta: settleMeta,
      })
        .then(() => maybeNotifyLowBalance(userId))
        .catch((e) => console.warn("[billing] settle failed (swallowed):", e));
    }
  } else if (isManaged && reserveId) {
    // No billable output (empty/aborted before any text) — release the hold
    // so the reserved credit returns to available immediately.
    void releaseReserve(userId, reserveId).catch(() => {});
  }
}
