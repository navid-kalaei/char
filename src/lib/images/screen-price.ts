// The image screen's share of the image price (billing audit 2026-10-11 F2).
//
// Every delivered image is classified by `image_screen` (screen.ts) and until
// 2026-10-14 that call was platform-paid OUTSIDE the 3× image markup — a $0.03
// Venice image really netted 2.4×. The 2026-08-06 policy ("priced into the
// image price") is now made literal: the catalog loader adds THIS number to every
// row's `priceMicroPerImage`, so the hold, the settle, every balance gate and
// every price button move together (one fold, image-catalog.ts).
//
// Nothing here is a hand-typed price. The number is the branded catalog price
// of the ACTIVE `image_screen` pin (admin-repinnable, /admin/prompts) at the
// measured screen token shape — a repin or a catalog price edit moves the image
// price with it. The catalog price is already MARGIN_TARGET × its backend cost,
// so the all-in image price stays ≥ 3× all-in COGS by construction; the settle
// stamps the screen's ACTUAL reported cost into the debit's COGS (deliver.ts),
// which is what lets the realized-margin sweep judge the true ratio.

import { resolveCatalogModel } from "@/lib/billing/char-catalog";
import { quoteFromTokensPriceMicro } from "@/lib/billing/usage-pricing";
import { imageScreenEnabled } from "@/lib/moderation-config";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { TASK_DEFS } from "@/lib/prompts/tasks";
import { reportError } from "@/lib/report-error";

/** Measured image_screen prompt tokens — usage_event, 1,387 rows, 2026-10-11:
 *  avg 3,436 on 832×1216 renders (the image part dominates; the text is ~500).
 *  A pricing ESTIMATE, not a price: the price is the catalog row's. Re-measure
 *  when the render size or the screen model changes. */
export const IMAGE_SCREEN_PROMPT_TOKENS_EST = 3_500;

/** Same TTL class as the catalog loaders: the pin and the catalog price both
 *  live in Postgres and converge across replicas within seconds. */
const SCREEN_PRICE_TTL_MS = 5_000;
let cached: { value: number; at: number } | null = null;

/** The screen's share of one image's price, µUSD. 0 when the screen is off
 *  (no call, no cost). 0 + an error report when the screen is ON but its model
 *  can't be resolved — the render then fails closed at the screen and releases
 *  its hold, so nothing is under-charged; the report says why the price fell. */
export async function imageScreenPriceMicro(): Promise<number> {
  if (!imageScreenEnabled()) return 0;
  const now = Date.now();
  if (cached && now - cached.at < SCREEN_PRICE_TTL_MS) return cached.value;
  const def = TASK_DEFS.image_screen;
  const active = await getActivePrompt("image_screen").catch(() => null);
  const model = await resolveCatalogModel(active?.model ?? def.model).catch(() => null);
  let value = 0;
  if (model) {
    value = quoteFromTokensPriceMicro(model.price, IMAGE_SCREEN_PROMPT_TOKENS_EST, def.outputTokenCap).costMicro;
  } else {
    reportError("images.screen-price/unresolved", new Error("image_screen model not in catalog"), {
      pin: active?.model ?? def.model,
    });
  }
  cached = { value, at: now };
  return value;
}

/** Test seam: drop the memo so a repin/catalog edit in the same process is seen. */
export function resetImageScreenPriceCache(): void {
  cached = null;
}
