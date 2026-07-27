import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/**
 * µUSD → the price string the studio puts ON the generate button and beside each
 * model. Two decimals because that is the granularity of the roster ($0.02) and
 * of a wallet balance; a price that rendered as "$0.0200" would read as a
 * technical figure rather than a thing you are about to be charged.
 */
export function usdFromMicro(micro: number): string {
  return `$${(micro / MICRO_PER_USD).toFixed(2)}`;
}
