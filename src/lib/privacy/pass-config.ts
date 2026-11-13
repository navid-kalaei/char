// The Privacy Pass's numbers — ONE declaration each (CLAUDE.md hygiene rule 3).
// A wallet-debited 30-day pass for private chats
// (docs/roadmap/engineering/private-encrypted-chats.md §11.1). Pure and
// client-safe: the UI prints the price and the grace length from here, the
// server charges and sweeps from here. `pass-config.test.ts` fails if a bare
// copy of a literal reappears elsewhere in `src/`.

/** What one 30-day period costs, µUSD ($5.99). Paid balance only. */
export const PRIVACY_PASS_PRICE_MICRO = 5_990_000;
/** Fixed-length periods — no 29th–31st problem. */
export const PASS_PERIOD_DAYS = 30;
/** After a failed renewal the pass keeps working this long while it retries. */
export const PASS_GRACE_DAYS = 5;
/** The "your balance won't cover the renewal" email goes this long before period end. */
export const PASS_RENEWAL_WARNING_DAYS = 3;

export const DAY_MS = 86_400_000;
export const PASS_PERIOD_MS = PASS_PERIOD_DAYS * DAY_MS;
export const PASS_GRACE_MS = PASS_GRACE_DAYS * DAY_MS;
export const PASS_RENEWAL_WARNING_MS = PASS_RENEWAL_WARNING_DAYS * DAY_MS;
/** A grace-period renewal is retried at most this often (the sweep runs hourly). */
export const PASS_RETRY_INTERVAL_MS = DAY_MS;

/** The ledger `source` AND `meta.kind` of a pass debit; its refId is
 *  `${userId}:${periodStartMs}` — one debit per period, idempotent. */
export const PRIVACY_PASS_SOURCE = "privacy_pass";

/** The sweep's default cadence (`CHAR_PRIVACY_PASS_INTERVAL_MS`; 0 = off). */
export const DEFAULT_PRIVACY_PASS_INTERVAL_MS = 3_600_000;
