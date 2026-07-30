import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import type { PublicImageModel } from "@/lib/validators";

/**
 * µUSD → the price string the studio puts ON the generate button and beside each
 * model. Two decimals because that is the granularity of the roster ($0.02) and
 * of a wallet balance; a price that rendered as "$0.0200" would read as a
 * technical figure rather than a thing you are about to be charged.
 */
export function usdFromMicro(micro: number): string {
  return `$${(micro / MICRO_PER_USD).toFixed(2)}`;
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
