// Platform-COGS cap alarm — did the platform pay providers more than
// PLATFORM_COGS_DAILY_CAP_MICRO in the last 24 hours?
//
// This is the ONLY watcher platform-paid spend has. The free-action screens
// (publish_screen, card_screen) are recorded in `usage_event`, NEVER in the
// wallet ledger (decided policy: platform COGS, never charged), so the
// realized-margin sweep is structurally blind to them — revenue is $0 by design
// and "margin" doesn't apply. Total spend is the only question you can ask
// about them, and this asks it — the class of bug it exists for is a retry loop
// or a screen firing on every request, where each individual call looks
// perfectly normal. The IMAGE screen is different since 2026-10-14: it is priced
// into the image and its cost lands in the image debit's baseCostMicro
// (`cogsClass: "ledger"`), so the ledger leg below already counts it.
// ponytail: a REFUSED image's screen is released, never debited, and so goes
// uncounted here — bounded at REFUSAL_STRIKES_PER_DAY × ~$0.0026 per user per
// day; join usage_event to generated_image.screen_verdict if that ever matters.
//
// ponytail: absolute daily cap, not a trailing-median "is today unusual?"
// baseline — at current volume the operator knows what normal is, and the
// median machine this replaced deliberately went silent below $1/day of
// baseline spend. Re-adopt the median (git history) when bumping the cap
// becomes a monthly chore.

import { sql } from "drizzle-orm";
// Relative-safe alias + explicit /index: the strip-only script loader honours
// neither a bare alias nor a dir import.
import { db } from "@/db/index";
import { PLATFORM_COGS_DAILY_CAP_MICRO } from "@/lib/billing/margin-policy";
import { costMicroSql } from "@/lib/billing/margin-sql";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { LLM_TASKS, TASK_DEFS } from "@/lib/prompts/tasks";
import { alertPaymentAnomaly } from "@/lib/report-error";

/**
 * Tasks whose usage_event rows are ALREADY counted by the ledger leg
 * (`cogsClass: "ledger"` — platform-called, but the flat settle carries the
 * summed COGS into wallet_ledger meta.baseCostMicro). Their usage rows must be
 * EXCLUDED from the usage leg or every run double-counts — the bug this alarm
 * shipped with on 2026-08-16. Derived from TASK_DEFS: `cogsClass` is a REQUIRED
 * field, so tsc forces the classification for every new task.
 */
export const LEDGER_COVERED_TASKS = LLM_TASKS.filter(
  (t) => TASK_DEFS[t].cogsClass === "ledger"
);

/**
 * Total platform COGS over the trailing 24h (µUSD) — BOTH halves of what we pay
 * providers:
 *  - `usage_event` COGS for platform-paid work that never reaches the ledger:
 *    screens and non-runTask task rows (`dedup_key IS NULL` excludes runTask's
 *    user-billed `task:<runId>` rows), BOTH minus the ledger-covered tasks. Rows
 *    with task IS NULL predate the attribution column (2026-08-16); they keep
 *    the old NULL-dedup heuristic and have long aged out of a 24h window.
 *  - `wallet_ledger` COGS on priced debits, via the same one-definition
 *    fragment the margin sweep uses.
 * A trailing 24h window from now(), not the calendar day — the live calendar
 * day is always partial and would under-report the spike until it is over.
 */
async function loadCogs24hMicro(): Promise<number> {
  const { rows } = await db.execute<{ micro: string }>(
    sql`SELECT (
            COALESCE((SELECT SUM(cost_usd) * ${MICRO_PER_USD}
               FROM usage_event
              WHERE created_at > now() - interval '24 hours'
                AND (kind = 'screen' OR (kind = 'task' AND dedup_key IS NULL))
                AND (task IS NULL OR task NOT IN (${sql.join(
                  LEDGER_COVERED_TASKS.map((t) => sql`${t}`),
                  sql`, `
                )}))), 0)
          + (SELECT ${sql.raw(costMicroSql())}
               FROM wallet_ledger
              WHERE created_at > now() - interval '24 hours')
          )::bigint AS micro`
  );
  return Number(rows[0]?.micro ?? 0);
}

/** Pure threshold: over the cap or not. Exported for the unit test. */
export function cogsOverCap(last24hMicro: number): boolean {
  return last24hMicro > PLATFORM_COGS_DAILY_CAP_MICRO;
}

export interface PlatformCogsSweepResult {
  /** Trailing-24h platform COGS (µUSD); null = the read FAILED — never rendered
   * as 0 (fragility rule 7). */
  cogs24hMicro: number | null;
}

/**
 * One platform-COGS sweep. Read-only; never throws (a background sweep that
 * throws takes its scheduler's tick down with it).
 */
export async function runPlatformCogsSweep(): Promise<PlatformCogsSweepResult> {
  try {
    const micro = await loadCogs24hMicro();
    if (cogsOverCap(micro)) {
      const usd = (m: number): string => `$${(m / MICRO_PER_USD).toFixed(2)}`;
      alertPaymentAnomaly("platform-cogs-spike", {
        action: `platform COGS in the last 24h (${usd(micro)}) crossed the ${usd(PLATFORM_COGS_DAILY_CAP_MICRO)}/day cap — check /admin/analytics for the product that moved, then usage_event and the ledger for a retry loop or a runaway screen`,
        last24hMicro: micro,
        capMicroPerDay: PLATFORM_COGS_DAILY_CAP_MICRO,
      });
    }
    return { cogs24hMicro: micro };
  } catch (err) {
    console.error("[platform-cogs] sweep failed (will retry next tick):", err);
    return { cogs24hMicro: null };
  }
}
