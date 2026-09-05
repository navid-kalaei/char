// The ONE place a reply-length setting becomes a per-turn cap. Two numbers come
// out, and they are deliberately different:
//   visible  — what the USER asked for: the composer's reply reserve, the wallet
//              hold's targetReply (reserveTurn multiplies it itself), the token
//              readout. Never above REPLY_TOKENS_CEILING.
//   provider — what the PROVIDER is sent as max_tokens: `visible` widened by the
//              model's reasoning multiplier, so hidden thinking has its own room
//              instead of eating the reply (2026-09-03: 255 of a 300 cap went to
//              DeepSeek's reasoning and the visible reply was cut mid-sentence).
//   reasoningBudget — `provider − visible`, sent as OpenRouter's
//              `reasoning.max_tokens`. Widening alone was not enough (2026-09-05):
//              one `max_tokens` is a SHARED pot, and reasoning length does not
//              track the reply target (p50 727 / p90 1008 tokens at any setting),
//              so 857 of a 900 pot went to thinking and 43 tokens of reply came
//              back. KNOW WHAT THIS IS NOT: on DeepSeek V4 Pro via OpenRouter the
//              bound is a soft nudge, not a cap (bound 100 → 220–625 thinking
//              tokens measured; `effort` changes nothing). The lever that works
//              is the catalog's `reasoningInChat: false`, which makes the chat
//              route hand THIS resolver a non-reasoning view of the model
//              (char-catalog.ts `forChatTurn`) — provider == visible, budget 0,
//              and the provider is told `reasoning:{enabled:false}`. The budget
//              never changes `provider`, so the wallet hold is untouched.
// `0` means "model max": the model's real output limit, bounded by the ceiling.
// Precedence: per-chat override → user default. Pure apart from the async
// model-limit lookup, so it is unit-tested by value.

import { type CharModel, getCredentialFrom, loadCharConfig, reasoningOutputCap } from "@/lib/billing/char-catalog";
import { getModelCapabilities, type ModelCapabilities } from "@/lib/connection/model-capabilities";
import { REPLY_TOKENS_CEILING, REPLY_TOKENS_MODEL_MAX } from "@/lib/prompts/context-budget";

export interface ReplyCap {
  visible: number;
  provider: number;
  /** `provider − visible`: the thinking allowance sent as `reasoning.max_tokens`
   *  on a managed reasoning model; 0 (send nothing) otherwise. */
  reasoningBudget: number;
  /** Where `visible` came from — the chat menu's right-hint. */
  source: "default" | "chat" | "model_max";
}

export interface ReplyCapInput {
  /** settings.connection.maxTokens (0 allowed). */
  userMaxTokens: number;
  /** chat.replyTokensOverride — null = inherit the user default (0 allowed). */
  chatOverride: number | null;
  /** Existing clamp basis (settings.maxContextTokens): a reply can't exceed the budget. */
  maxContextTokens: number;
  /** The model's real output limit when known (catalog backends / BYOK caps), else null. */
  modelMaxOutput: number | null;
  /** Managed turn model, for the reasoning multiplier; null on BYOK. */
  charModel: Pick<CharModel, "reasoning" | "reasoningReserveMultiplier"> | null;
}

export function resolveReplyCap(a: ReplyCapInput): ReplyCap {
  const requested = a.chatOverride ?? a.userMaxTokens;
  const fromChat = a.chatOverride !== null;
  let visible: number;
  let source: ReplyCap["source"];
  if (requested === REPLY_TOKENS_MODEL_MAX) {
    visible = Math.min(a.modelMaxOutput ?? REPLY_TOKENS_CEILING, REPLY_TOKENS_CEILING);
    source = "model_max";
  } else {
    visible = Math.min(Math.floor(requested), REPLY_TOKENS_CEILING);
    source = fromChat ? "chat" : "default";
  }
  if (a.maxContextTokens > 0) visible = Math.min(visible, Math.floor(a.maxContextTokens));
  // A reply can't be longer than the model can emit — an explicit 5000 on a
  // 4096-output model is 4096 (the provider would 400 or cut it anyway).
  if (a.modelMaxOutput != null && a.modelMaxOutput > 0) visible = Math.min(visible, a.modelMaxOutput);
  visible = Math.max(1, visible);

  // The reasoning surcharge is the SAME multiplier the wallet hold uses
  // (reserveTurn: effMaxTokens × reasoningReserveMultiplier), so the cap we send
  // and the money we reserve for it cannot drift apart. `reasoningOutputCap` is
  // a no-op for non-reasoning models — pass a full CharModel-shaped pick.
  let provider = a.charModel
    ? reasoningOutputCap(a.charModel as CharModel, visible)
    : visible;
  if (a.modelMaxOutput != null && a.modelMaxOutput > 0) provider = Math.min(provider, a.modelMaxOutput);
  provider = Math.max(1, provider);
  // Only a reasoning model gets a partition; on anything else provider ==
  // visible and the budget is 0 by construction (nothing is sent).
  const reasoningBudget = a.charModel?.reasoning ? Math.max(0, provider - visible) : 0;
  return { visible, provider, reasoningBudget, source };
}

/**
 * The model's real output limit, or null when unknown. Managed: the MINIMUM
 * `max_completion_tokens` across the catalog backends that OpenRouter's cached
 * model list knows (failover means the smallest may serve the turn). BYOK: the
 * caps already fetched for the connection model. Never throws; unknown → null,
 * and the ceiling then bounds "0 = model max".
 */
export async function modelMaxOutputFor(
  charModel: CharModel | null,
  byokCaps: ModelCapabilities | null
): Promise<number | null> {
  if (!charModel) return byokCaps?.maxOutput ?? null;
  const config = await loadCharConfig().catch(() => null);
  if (!config) return null;
  const limits = await Promise.all(
    charModel.backends.map(async (b) => {
      try {
        const cred = getCredentialFrom(config, b.credential);
        return (await getModelCapabilities(cred.provider, b.model))?.maxOutput ?? null;
      } catch {
        return null;
      }
    })
  );
  const known = limits.filter((n): n is number => typeof n === "number" && n > 0);
  return known.length > 0 ? Math.min(...known) : null;
}
