import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import type { PublicImageModel } from "@/lib/validators";

/** µUSD in one cent — the threshold below which two decimals would lie. */
const MICRO_PER_CENT = 10_000;

/**
 * µUSD → the price string the studio puts ON the generate button and beside each
 * model. Whole-cent figures keep the money-standard two decimals; sub-cent
 * prices exist in the roster (`quick` sells at $0.0025 — see
 * docs/operations/image-model-pricing.md) and MUST NOT round to a lying
 * "$0.00", so those render up to four decimals with trailing zeros trimmed.
 */
export function usdFromMicro(micro: number): string {
  const usd = micro / MICRO_PER_USD;
  if (micro % MICRO_PER_CENT === 0) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(4).replace(/0+$/, "")}`;
}

/**
 * µUSD → a ROUGH figure for an estimate, where four decimals are false
 * precision no one reads: money's two decimals, prefixed `~`. Sub-cent it says
 * `under $0.01` — `$0.00` would read as free (fragility rule 13), `~$0.01` would
 * quote 7× a one-card deal, and `<$0.01` read as code to a first-time user. The
 * exact figure still belongs on anything the user is actually charged; this is
 * for "about what will this cost me".
 */
export function usdRoughFromMicro(micro: number): string {
  return micro < MICRO_PER_CENT ? "under $0.01" : `~$${(micro / MICRO_PER_USD).toFixed(2)}`;
}

/**
 * The roster's price FLOOR — "from $0.02 an image" (§03) and the threshold the
 * header wallet turns amber below (§01). Derived from the live roster rather than
 * written down, so a roster edit can never leave a stale price in the copy.
 * `undefined` for an empty roster: no floor is honest, a "$0.00" floor is a lie.
 */
export function cheapestImageMicro(models: PublicImageModel[]): number | undefined {
  const prices = models.map((m) => m.priceMicroPerImage);
  return prices.length > 0 ? Math.min(...prices) : undefined;
}
