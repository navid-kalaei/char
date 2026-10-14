// "This campaign's budget is used up" — ONE Discord message per budget value,
// across replicas and restarts (docs/architecture/promotions.md §5.6). Not a
// payment anomaly (no 🚨, no Sentry error): an expected operational event that
// asks an admin to raise the budget or let the campaign stop.
//
// The exactly-once marker is a promo_audit row (actor 'system', action
// 'budget_exhausted') claimed INSIDE the caller's transaction while it holds
// the campaign row lock, so concurrent refusals serialize and only the first
// inserts. The marker is keyed on the budget VALUE: raising the budget re-arms
// the alert with no extra state. Accepted edge: lowering it back to a value
// that already alerted stays silent.

import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { adminPromoCampaignUrl } from "@/lib/app-urls";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const BUDGET_EXHAUSTED_ACTION = "budget_exhausted";

export interface BudgetExhaustedFacts {
  campaignId: string;
  campaignName: string;
  budgetMicro: number;
  grantedMicro: number;
  /** The grant that no longer fits (granted + amount > budget). */
  amountMicro: number;
}

/** Claim the marker for this budget value. Call inside the transaction that
 *  holds the campaign row `FOR UPDATE`. true = THIS call inserted it, so the
 *  caller (and only it) posts the alert after commit. */
export async function claimBudgetExhausted(tx: Tx, f: BudgetExhaustedFacts): Promise<boolean> {
  const detail = JSON.stringify({ budgetMicro: f.budgetMicro, grantedMicro: f.grantedMicro, amountMicro: f.amountMicro });
  const ins = await tx.execute(
    sql`INSERT INTO promo_audit (id, campaign_id, actor, action, detail)
        SELECT ${randomUUID()}::uuid, ${f.campaignId}, 'system', ${BUDGET_EXHAUSTED_ACTION}, ${detail}::jsonb
         WHERE NOT EXISTS (
           SELECT 1 FROM promo_audit
            WHERE campaign_id = ${f.campaignId}
              AND action = ${BUDGET_EXHAUSTED_ACTION}
              AND (detail->>'budgetMicro')::bigint = ${f.budgetMicro})`,
  );
  return (ins.rowCount ?? 0) === 1;
}

const usd = (micro: number) => `$${(micro / MICRO_PER_USD).toFixed(2)}`;

/** The message. Aggregate only — it names no user, whatever the caller passes.
 *  Env tag first: dev and prod share one Discord server. Exported for tests. */
export function budgetExhaustedMessage(f: BudgetExhaustedFacts & { people: number }): string {
  const envName = process.env.CHAR_ENV || "dev";
  return [
    `💸 **[${envName}] ${f.campaignName} budget used up**`,
    `${usd(f.grantedMicro)} of ${usd(f.budgetMicro)} granted · ${f.people} people · grant ${usd(f.amountMicro)}`,
    `${resolveAppUrl()}${adminPromoCampaignUrl(f.campaignId)}`,
  ].join("\n");
}

/** Post the alert AFTER the claiming transaction committed. Fire-and-forget:
 *  never throws, never awaited by the grant path. */
export function postBudgetExhausted(f: BudgetExhaustedFacts): void {
  void (async () => {
    const r = await db.execute<{ n: string }>(
      sql`SELECT COUNT(*) AS n FROM promo_redemption WHERE campaign_id = ${f.campaignId}`,
    );
    const { postDiscordBilling } = await import("@/lib/report-error");
    postDiscordBilling(budgetExhaustedMessage({ ...f, people: Number(r.rows[0]?.n ?? 0) }));
  })().catch((err: unknown) => {
    void import("@/lib/report-error")
      .then((m) => m.reportError("billing.promo-budget-alert", err, { campaignId: f.campaignId }))
      .catch(() => {});
  });
}
