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

import { resolveCatalogModel, type CharModel } from "@/lib/billing/char-catalog";
import { resolveReplyCap } from "@/lib/billing/reply-cap";
import { maybeNotifyLowBalance } from "@/lib/billing/notify";
import {
  cogsFromQuote,
  getBalance,
  recordSettleInputs,
  releaseReserve,
  reserveForTurn,
  settleTurn,
} from "@/lib/billing/wallet";
import { type WireMessage } from "@/lib/connection/connection";
import { type ServedBackend } from "@/lib/inference/chat-inference";
import { getProvider } from "@/lib/connection/providers";
import { hasSecret } from "@/lib/connection/secrets";
import { type AppSettings } from "@/lib/settings/settings";
import { estimateMessagesTokens } from "@/lib/prompts/tokens";
import { preloadTokenizer } from "@/lib/prompts/tokenizer";
import { MICRO_PER_USD, quoteBaseCostMicro, quoteMaxFromPriceMicro } from "@/lib/billing/usage-pricing";
import { managedChargeMicro, managedReserveMicro } from "@/lib/billing/cost-plus";
import { CHARGE_BASIS_KEY } from "@/lib/billing/margin-sql";

// The reserve pad (RESERVE_PAD, usage-pricing.ts) lives with the reserve math it
// pads — a stale duplicate of it used to sit here, unread, while the docs
// pointed at it. Why the pad exists: the provider bills its own token counts,
// which can exceed ours on BOTH sides (a llama3 tokenizer runs ~24% over
// tiktoken on dense CJK/code; a reasoning model bills thinking beyond the cap).

export interface ReserveTurnArgs {
  userId: string;
  /** Resolved catalog model for a managed turn; null for BYOK. */
  charModel: CharModel | null;
  /** Whether this turn is managed (charModel !== null). */
  isManaged: boolean;
  /** The composed prompt messages (for the prompt-token estimate). */
  messages: WireMessage[];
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

  // Estimate prompt tokens with the REAL backend tokenizer, not the branded
  // catalog id (which has no tokenizer → char/4 heuristic). Settle uses the
  // provider's real count, so a char/4 estimate under-reserves token-dense
  // prompts (CJK/code/emoji). Mirror the summariser (summariser.ts): resolve the
  // primary backend's model, preload its tokenizer (idempotent/cached), estimate.
  // Item 13 SITE B — an explicit catalog `tokenizer` wins over sniffing the real
  // model id, so a renamed/unknown backend still counts exactly.
  const realModel = charModel.backends[0]?.model ?? charModel.id;
  const tokId = charModel.tokenizer ?? null;
  await preloadTokenizer(realModel, tokId).catch(() => null);
  const estPrompt = estimateMessagesTokens(messages, realModel, tokId);
  // Reserve the MAXIMUM at the BRANDED all-in price (decision A/B: the user pays
  // the catalog price regardless of which backend serves). REASONING models bill
  // reasoning tokens as completion beyond max_tokens, so widen the reserved
  // completion by the model's reasoningReserveMultiplier (1 = no change), then pad
  // the whole estimate (prompt + completion) for tokenizer/count drift (RESERVE_PAD).
  // priceKnown is always true (admin-set price).
  const reasoningMult = charModel.reasoningReserveMultiplier ?? 1;
  const reserveCompletion = Math.ceil(effMaxTokens * reasoningMult);
  const baseQuote = quoteMaxFromPriceMicro(charModel.price, estPrompt, reserveCompletion);
  // Under cost-plus the hold covers the CEILING (PRICE_CEILING_FACTOR × the
  // estimate) — the most a turn can be charged — so "a hold covers its charge"
  // keeps holding and the settle-exceeds-reserve alarm keeps meaning something.
  const maxCostMicro = managedReserveMicro(charModel.price, estPrompt, reserveCompletion);
  const reservation = await reserveForTurn({
    userId,
    maxCostMicro,
    priceKnown: baseQuote.priceKnown,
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
  servedBackend: ServedBackend | null;
  /** Which OpenRouter HOST served it (P5), when reported. `servedBackend` says
   *  which catalog entry ran; this says which of the ~30 candidate hosts behind
   *  that entry actually did — the two are different attribution axes, and only
   *  this one can show a `provider.order` pin quietly falling back. */
  servedHost: string | null;
  chatId: string;
  characterId: string;
  /** The turn belongs to a PRIVATE chat (private-chat.ts). Required, so no call
   *  site can default it: the low-balance notice names the character whose turn
   *  tripped it, and an email about a private chat never names the character
   *  (spec §11.4 — it identifies the conversation as well as a title would). */
  privateChat: boolean;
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
    // hold. Idempotent on reserveId. Charge = cost-plus (cost-plus.ts): the
    // provider's cost × MARGIN_TARGET clamped at the ceiling, whichever backend
    // served; base cost = char's REAL backend spend, so per-turn margin =
    // actual − base stays exact.
    if (charModel && reserveId) {
      const charge = managedChargeMicro({
        providerCostUsd: args.providerCostUsd,
        price: charModel.price,
        promptTokens: args.promptTokens,
        completionTokens: args.completionTokens,
        model: charModel.id,
        scope: "chat",
      });
      const actualMicro = charge.costMicro;
      // Resolve the ACTUAL served backend (after failover) so its operator-declared
      // cost (if any) is the COGS base — else fall back to primary. Item 11:
      // quoteBaseCostMicro prefers provider-reported → catalog backend cost →
      // segment-safe table, so managed margin no longer name-sniffs the id.
      const servedBk =
        charModel.backends.find(
          (b) =>
            b.model === args.servedBackend?.model &&
            b.credential === args.servedBackend?.credential
        ) ?? charModel.backends[0];
      const realModel = args.servedBackend?.model ?? servedBk?.model ?? charModel.id;
      const base = quoteBaseCostMicro({
        providerCostUsd: args.providerCostUsd,
        backendCost: servedBk?.cost ?? null,
        realModel,
        promptTokens: args.promptTokens,
        completionTokens: args.completionTokens,
      });
      const settleMeta = {
        // Spend category tag (spend-categories.ts). Historical chat debits
        // predate it, so category SQL still COALESCEs a missing kind to "chat".
        kind: "chat",
        model: charModel.id,
        realModel,
        // Omitted entirely when the provider didn't name a host, so an OpenRouter
        // turn that reported one is distinguishable from a source that never can
        // (a null would read as "we asked and got nothing" for both).
        ...(args.servedHost ? { servedHost: args.servedHost } : {}),
        credential: args.servedBackend?.credential ?? null,
        chatId: args.chatId,
        characterId: args.characterId,
        commissionPercent: 0,
        [CHARGE_BASIS_KEY]: charge.basis,
      };
      // Item 11: mark the base as an ESTIMATE (substring-table guess) vs a quote
      // (provider-reported or operator-declared) so margin analytics can weight
      // it. The wallet seam merges this into the stored meta (DebitCogs).
      const cogs = cogsFromQuote(base.costMicro, base.priceKnown);
      // Durable settle anchor FIRST (awaited): persist the actual charge +
      // meta onto the reserve row so a failed/lost debit below can be
      // finished exactly by reconcileUnsettledReserves. Best-effort — if even
      // this write fails the sweep falls back to releasing the un-metered hold.
      await recordSettleInputs({
        userId,
        reserveId,
        actualCostMicro: actualMicro,
        cogs,
        meta: settleMeta,
      }).catch((e) => console.warn("[billing] settle-anchor write failed (swallowed):", e));
      void settleTurn({
        userId,
        reserveId,
        actualCostMicro: actualMicro,
        cogs,
        meta: settleMeta,
      })
        // The notice names the character whose turn tripped it — this chat's
        // pinned card, already in the settle meta above.
        .then(() =>
          maybeNotifyLowBalance(userId, args.privateChat ? {} : { cardId: args.characterId })
        )
        .catch((e) => console.warn("[billing] settle failed (swallowed):", e));
    }
  } else if (isManaged && reserveId) {
    // No billable output (empty/aborted before any text) — release the hold
    // so the reserved credit returns to available immediately.
    void releaseReserve(userId, reserveId).catch(() => {});
  }
}

export type ChatCreditGate =
  | { blocked: false }
  | { blocked: true; requiredUsd: number; availableUsd: number };

// Advisory-only floor for a turn with no composed messages yet (fresh chat) —
// biased conservative (character/persona system prompts often run several
// hundred tokens) since a false positive (notice shown, turn would've been
// fine) is cheap but a false negative defeats the point of the notice.
const MIN_TURN_PROMPT_TOKENS = 700;

/**
 * Pre-send, NON-blocking check for a fresh/empty chat: is the user on the
 * managed connection with no usable BYOK connection, and short of even a
 * minimal turn's cost? Used only to power an upfront UI notice — `reserveTurn`
 * remains the sole enforcement point.
 */
export async function resolveChatCreditGate(
  userId: string,
  settings: AppSettings
): Promise<ChatCreditGate> {
  if (await hasUsableByokConnection(userId, settings)) return { blocked: false };

  const provider = getProvider(settings.connection.source);
  // Active BYOK, even if misconfigured, is out of scope here — that's a
  // connection problem, not a credit problem.
  if (!provider?.managed) return { blocked: false };

  const charModel = await resolveCatalogModel(settings.connection.model);
  if (!charModel) return { blocked: false };

  // Resolve the cap the way the turn will (a raw 0 here would price the gate at
  // "model max = nothing"); no chat exists yet, so no per-chat override applies.
  const cap = resolveReplyCap({
    userMaxTokens: settings.connection.maxTokens,
    chatOverride: null,
    maxContextTokens: settings.maxContextTokens,
    modelMaxOutput: null,
    charModel,
  });
  const requiredMicro = managedReserveMicro(charModel.price, MIN_TURN_PROMPT_TOKENS, cap.visible);
  const { availableMicro } = await getBalance(userId);
  if (availableMicro >= requiredMicro) return { blocked: false };
  return {
    blocked: true,
    requiredUsd: requiredMicro / MICRO_PER_USD,
    availableUsd: Math.max(0, availableMicro) / MICRO_PER_USD,
  };
}

// "Usable" mirrors the precedent in api/connection/models/route.ts: alt-routing
// (reverseProxy/customUrl/azureBaseUrl) counts as configured even with no
// stored key; otherwise a present secret does. Checks the active connection
// AND every saved profile (a stashed-but-inactive working BYOK profile still
// means the user isn't stuck). Dedupes secret lookups by provider.secretKey
// (secrets are stored per-source, not per-profile) and uses hasSecret()
// (presence only) over readSecretValue() (decrypts) since only presence matters.
async function hasUsableByokConnection(userId: string, settings: AppSettings): Promise<boolean> {
  const conns = [settings.connection, ...settings.connectionProfiles.map((p) => p.connection)];
  const checkedSecretKeys = new Set<string>();
  for (const conn of conns) {
    const provider = getProvider(conn.source);
    if (!provider || provider.managed) continue;
    const hasAltRouting = Boolean(
      conn.reverseProxy?.trim() || conn.customUrl?.trim() || conn.azureBaseUrl?.trim()
    );
    if (hasAltRouting) return true;
    if (!provider.secretKey || checkedSecretKeys.has(provider.secretKey)) continue;
    checkedSecretKeys.add(provider.secretKey);
    if (await hasSecret(userId, provider.secretKey)) return true;
  }
  return false;
}
