// What one dealt suggestion card costs — the ONE place both the dealer
// (creator-deal.ts: the hold, then the charge) and the buttons' "est."
// (creator-store.ts readDealEstimate) get their numbers from.
//
// Cost-plus since 2026-09-17 (B13, cast-page audit): a card is charged like
// every other managed call — provider cost × MARGIN_TARGET, clamped by
// PRICE_CEILING_FACTOR — through `managedChargeMicro` (billing/cost-plus.ts).
// It used to be a flat 2,100 µUSD literal calibrated on a 546-token prompt; the
// prompt grew to ~2,375 tokens and host routing spread the per-card cost 4.8×,
// so a card served by the dearest host cost 2,650 and lost money.
// Separate module so creator-store can quote without importing the dealer
// (which imports creator-store).

import type { ModelMessage } from "ai";
import { managedReserveMicro } from "@/lib/billing/cost-plus";
import { reasoningOutputCap, resolveCatalogModel, type CharModel } from "@/lib/billing/char-catalog";
import { quoteFromTokensPriceMicro } from "@/lib/billing/usage-pricing";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { renderTemplate } from "@/lib/prompts/task-executor";
import { estimateMessagesTokens } from "@/lib/prompts/tokens";
import { preloadTokenizer } from "@/lib/prompts/tokenizer";
import { TASK_DEFS } from "@/lib/prompts/tasks";

/** Typical completion of one card, for the "est." only (the hold uses the task's
 *  full output cap). Measured 2026-09-16 on glm-5.2: 113–155 tokens. */
export const DEAL_CARD_COMPLETION_TOKENS = 150;

export interface DealCardQuote {
  active: Awaited<ReturnType<typeof getActivePrompt>>;
  model: CharModel;
  messages: ModelMessage[];
  promptTokens: number;
  /** The per-card "est." — the model's price over this prompt and a typical reply. */
  estimateMicro: number;
  /** The per-card hold — the cost-plus ceiling over this prompt and the full cap. */
  holdMicro: number;
}

/**
 * Render one card's prompt and price it. `modelId` is the hand's frozen model
 * (null = the admin pin); a frozen model that no longer resolves falls back to
 * the pin. Null when the model or the variables don't resolve — the caller
 * treats that as a failed card, never as a free one.
 */
export async function dealCardQuote(
  modelId: string | null,
  vars: { idea: string; angle: string; avoid: string },
): Promise<DealCardQuote | null> {
  const def = TASK_DEFS.creator_suggestion;
  const parsed = def.variables.safeParse(vars);
  if (!parsed.success) return null;
  const active = await getActivePrompt("creator_suggestion");
  const model =
    (modelId ? await resolveCatalogModel(modelId) : null) ?? (await resolveCatalogModel(active.model));
  if (!model) return null;
  const tokModel = model.backends[0]?.model ?? model.id;
  const tokId = model.tokenizer ?? null;
  await preloadTokenizer(tokModel, tokId).catch(() => null);
  const rendered = renderTemplate(active.template, parsed.data as Record<string, unknown>, def, model);
  const messages: ModelMessage[] = [
    { role: "system", content: rendered.system },
    { role: "user", content: rendered.user },
  ];
  const promptTokens = estimateMessagesTokens(
    [{ content: rendered.system }, { content: rendered.user }],
    tokModel,
    tokId,
  );
  return {
    active,
    model,
    messages,
    promptTokens,
    estimateMicro: quoteFromTokensPriceMicro(model.price, promptTokens, DEAL_CARD_COMPLETION_TOKENS).costMicro,
    // The stretched cap, same rule as runTask: the dealer retries WITHOUT the
    // no-reasoning knob when an endpoint rejects it, so thinking must stay covered.
    holdMicro: managedReserveMicro(model.price, promptTokens, reasoningOutputCap(model, def.outputTokenCap)),
  };
}
