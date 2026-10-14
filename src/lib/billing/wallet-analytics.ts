// Read-only billing analytics over the wallet ledger — the admin money
// dashboards (risk surface, platform stats, per-user leaderboard). Split out of
// wallet.ts so the ledger-mutation file stays focused on reserve/settle and the
// row-locked write path; everything here is a pure read and independently
// cacheable. All queries are raw `db.execute(sql`…`)` aggregates with bound
// parameters — no query-builder table handles needed. Admin-only (callers gate).

import { sql } from "drizzle-orm";
import { displayNowMs } from "@/lib/now";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db } from "@/db/index";
import { reqNum } from "@/db/coerce";
// The revenue/cost/margin expression is defined ONCE (./margin-sql) and spliced in
// with sql.raw — the four aggregates below must agree on the priced-debit subset
// (`kind='debit' AND meta ? 'baseCostMicro'`) or margin subtracts across mismatched
// row sets. Same for the top-up source list (topupsMicroSql, derived from the
// payment-provider registry). The fragments are internal literal text; every value
// stays a bound param.
import {
  costMicroSql,
  marginMicroSql,
  promoFundedMicroSql,
  promoGrantedMicroSql,
  promoReversedMicroSql,
  revenueMicroSql,
  topupsMicroSql,
} from "@/lib/billing/margin-sql";
import { CHARGEBACK_WINDOW_DAYS } from "@/lib/billing/timing";

// ── Risk / chargeback review ────────────────────────────────────────────────

export interface NegativeWallet {
  userId: string;
  /** Negative balance (a debt), µUSD. */
  balanceMicro: number;
  chargebackCount: number;
  refundCount: number;
  lastClawbackAt: string | null;
}

/** Users whose wallet is negative — a debt, usually a refund/chargeback on
 * already-spent credit (or a single over-cost turn). Most-negative first. */
export async function getNegativeWallets(limit = 100): Promise<NegativeWallet[]> {
  const lim = Math.min(500, Math.max(1, limit));
  const { rows } = await db.execute<{
    user_id: string;
    balance_micro: string;
    chargebacks: string;
    refunds: string;
    last_clawback: Date | null;
  }>(
    sql`SELECT w.user_id, w.balance_micro,
               COALESCE(c.chargebacks, 0) AS chargebacks,
               COALESCE(c.refunds, 0) AS refunds,
               c.last_clawback
          FROM wallet w
          LEFT JOIN LATERAL (
            SELECT COUNT(*) FILTER (WHERE kind = 'chargeback') AS chargebacks,
                   COUNT(*) FILTER (WHERE kind = 'refund') AS refunds,
                   MAX(created_at) FILTER (WHERE kind IN ('chargeback','refund')) AS last_clawback
              FROM wallet_ledger l WHERE l.user_id = w.user_id
          ) c ON true
         WHERE w.balance_micro < 0
         ORDER BY w.balance_micro ASC
         LIMIT ${lim}`
  );
  return rows.map((r) => ({
    userId: r.user_id,
    balanceMicro: Number(r.balance_micro),
    chargebackCount: Number(r.chargebacks),
    refundCount: Number(r.refunds),
    lastClawbackAt: r.last_clawback
      ? r.last_clawback instanceof Date
        ? r.last_clawback.toISOString()
        : String(r.last_clawback)
      : null,
  }));
}

export interface ClawbackEvent {
  id: string;
  userId: string;
  kind: "refund" | "chargeback";
  /** Signed (negative) amount, µUSD. */
  amountMicro: number;
  source: string | null;
  refId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
  reviewed: boolean;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}

/** Recent refund/chargeback ledger entries, newest first, LEFT JOINed with the
 * admin review log so the UI can show reviewed vs. needs-review. */
export async function getClawbackEvents(opts: { limit?: number } = {}): Promise<ClawbackEvent[]> {
  const limit = Math.min(500, Math.max(1, opts.limit ?? 200));
  const { rows } = await db.execute<{
    id: string;
    user_id: string;
    kind: "refund" | "chargeback";
    amount_micro: string;
    source: string | null;
    ref_id: string | null;
    meta: Record<string, unknown> | null;
    created_at: Date;
    reviewed_by: string | null;
    reviewed_at: Date | null;
    note: string | null;
  }>(
    sql`SELECT l.id, l.user_id, l.kind, l.amount_micro, l.source, l.ref_id, l.meta, l.created_at,
               r.reviewed_by, r.reviewed_at, r.note
          FROM wallet_ledger l
          LEFT JOIN clawback_review r ON r.source = l.source AND r.ref_id = l.ref_id
         WHERE l.kind IN ('refund','chargeback')
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ${limit}`
  );
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    kind: r.kind,
    amountMicro: Number(r.amount_micro),
    source: r.source,
    refId: r.ref_id,
    meta: r.meta,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    reviewed: r.reviewed_by != null,
    reviewedBy: r.reviewed_by ?? null,
    reviewedAt: r.reviewed_at
      ? r.reviewed_at instanceof Date
        ? r.reviewed_at.toISOString()
        : String(r.reviewed_at)
      : null,
    reviewNote: r.note ?? null,
  }));
}

export interface RiskCounts {
  negativeWalletCount: number;
  /** Σ of negative balances as a POSITIVE number (total outstanding debt), µUSD. */
  outstandingDebtMicro: number;
  // The "30d" in these names is historical wire naming — the actual window is
  // CHARGEBACK_WINDOW_DAYS (billing/timing.ts), which also drives the SQL below
  // and the dashboard card labels. Rename all consumers if the window changes.
  chargebacks30dMicro: number;
  refunds30dMicro: number;
  chargebacks30dCount: number;
  refunds30dCount: number;
  unreviewedClawbacks: number;
}

/** Headline risk numbers for the admin dashboard. */
export async function getRiskCounts(): Promise<RiskCounts> {
  // Display windows for the admin dashboard only — the DISPLAY clock, bound
  // (lib/now.ts). No money decision reads these counts.
  const now = new Date(displayNowMs()).toISOString();
  const [wallets, claw] = await Promise.all([
    db.execute<{ n: string; debt: string }>(
      sql`SELECT COUNT(*) AS n, COALESCE(-SUM(balance_micro), 0) AS debt
            FROM wallet WHERE balance_micro < 0`
    ),
    db.execute<{ cb_amt: string; rf_amt: string; cb_n: string; rf_n: string; unreviewed: string }>(
      sql`SELECT
            COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind='chargeback' AND l.created_at > ${now}::timestamptz - make_interval(days => ${CHARGEBACK_WINDOW_DAYS}::int)), 0) AS cb_amt,
            COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind='refund' AND l.created_at > ${now}::timestamptz - make_interval(days => ${CHARGEBACK_WINDOW_DAYS}::int)), 0) AS rf_amt,
            COUNT(*) FILTER (WHERE l.kind='chargeback' AND l.created_at > ${now}::timestamptz - make_interval(days => ${CHARGEBACK_WINDOW_DAYS}::int)) AS cb_n,
            COUNT(*) FILTER (WHERE l.kind='refund' AND l.created_at > ${now}::timestamptz - make_interval(days => ${CHARGEBACK_WINDOW_DAYS}::int)) AS rf_n,
            COUNT(*) FILTER (WHERE l.kind IN ('refund','chargeback') AND r.ref_id IS NULL) AS unreviewed
          FROM wallet_ledger l
          LEFT JOIN clawback_review r ON r.source = l.source AND r.ref_id = l.ref_id`
    ),
  ]);
  const w = wallets.rows[0];
  const c = claw.rows[0];
  return {
    negativeWalletCount: reqNum(w?.n, "n"),
    outstandingDebtMicro: reqNum(w?.debt, "debt"),
    chargebacks30dMicro: reqNum(c?.cb_amt, "cb_amt"),
    refunds30dMicro: reqNum(c?.rf_amt, "rf_amt"),
    chargebacks30dCount: reqNum(c?.cb_n, "cb_n"),
    refunds30dCount: reqNum(c?.rf_n, "rf_n"),
    unreviewedClawbacks: reqNum(c?.unreviewed, "unreviewed"),
  };
}

// ── Platform-wide & per-user breakdowns ─────────────────────────────────────

export interface Breakdown {
  /** Group key — model id, or character id. */
  key: string;
  /** Revenue charged to users for this group (µUSD). */
  revenueMicro: number;
  /** Provider cost for this group (µUSD). */
  costMicro: number;
  /** Cash margin = revenue − promo-funded − cost (µUSD; marginMicroSql). */
  marginMicro: number;
  /** Number of billed turns. */
  turns: number;
}

export interface PlatformStats {
  /** Window applied (days); 0 = all time. */
  sinceDays: number;
  /** Real money users paid in (payment-provider credits), µUSD. Windowed. */
  topupsMicro: number;
  /** Credit comped by admins (not real revenue), µUSD. Windowed. */
  compedMicro: number;
  /** Promo credit granted (codes, top-up bonuses, free grants — giveaways, not revenue), µUSD. Windowed. */
  promoGrantedMicro: number;
  /** Promo credit reversed (expiry sweeps + bonus clawbacks), µUSD. Windowed. */
  promoReversedMicro: number;
  /** Unspent, unexpired promo credit still outstanding (liability), µUSD. POINT-IN-TIME. */
  promoOutstandingMicro: number;
  /** Total spent on inference across all users (revenue), µUSD. Windowed. */
  spentMicro: number;
  /** The promo-funded share of priced spend (giveaway, not cash), µUSD. Windowed.
   * Rows predating the stamp read as cash (PROMO_FUNDED_KEY). */
  promoFundedMicro: number;
  /** What char paid providers for that inference (COGS), µUSD. Windowed. */
  providerCostMicro: number;
  /** CASH margin on inference = revenue − promo-funded − COGS over rows with a base cost. Windowed. */
  marginMicro: number;
  /** Refunds + chargebacks paid back out, µUSD. Windowed. */
  refundedMicro: number;
  /** Outstanding prepaid credit held across all wallets (liability), µUSD. POINT-IN-TIME. */
  liabilityMicro: number;
  /** Wallets with a positive balance. POINT-IN-TIME. */
  fundedWallets: number;
  /** Daily series within the window (oldest first). */
  daily: Array<{ day: string; addedMicro: number; spentMicro: number; marginMicro: number }>;
  /** Top models by revenue, within the window. */
  topModels: Breakdown[];
  /** Top characters by revenue, within the window. */
  topCharacters: Breakdown[];
}

export interface UserSpendRow {
  userId: string;
  /** Real money paid in (payment providers) within the window, µUSD. */
  topupsMicro: number;
  /** Credit comped by admins within the window, µUSD. */
  compedMicro: number;
  /** Promo credit granted (codes + bonuses) within the window, µUSD. */
  promoMicro: number;
  /** Spent on inference within the window, µUSD. */
  spentMicro: number;
  /** Cash margin earned on that spend within the window (promo-funded spend
   * counts as zero revenue), µUSD. */
  marginMicro: number;
  /** Billed turns within the window. */
  turns: number;
  /** Current wallet balance (point-in-time), µUSD. */
  balanceMicro: number;
}

/** Per-user spend/top-up leaderboard for admins. Windowed by `sinceDays` (0 =
 * all time) for the flow figures; balance is the current snapshot. Returns the
 * top 100 by combined top-up + spend so both heavy spenders and heavy funders
 * surface; the client can re-sort among them. Emails are resolved by the caller
 * (this layer only knows user ids). */
export async function getUserBreakdown(sinceDays = 30): Promise<UserSpendRow[]> {
  const now = new Date(displayNowMs()).toISOString(); // display window (lib/now.ts)
  const win = sinceDays > 0 ? sql` AND l.created_at >= ${now}::timestamptz - make_interval(days => ${sinceDays})` : sql``;
  const { rows } = await db.execute<{
    user_id: string;
    topups: string;
    comped: string;
    promo: string;
    spent: string;
    margin: string;
    turns: string;
    balance: string;
  }>(
    sql`SELECT l.user_id,
          ${sql.raw(topupsMicroSql("l."))} AS topups,
          COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source = 'admin'), 0) AS comped,
          ${sql.raw(promoGrantedMicroSql("l."))} AS promo,
          COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit'), 0) AS spent,
          ${sql.raw(marginMicroSql("l."))} AS margin,
          COUNT(*) FILTER (WHERE l.kind = 'debit') AS turns,
          COALESCE(MAX(w.balance_micro), 0) AS balance
        FROM wallet_ledger l
        LEFT JOIN wallet w ON w.user_id = l.user_id
        WHERE TRUE${win}
        GROUP BY l.user_id
        ORDER BY (
          ${sql.raw(topupsMicroSql("l."))}
          - SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit')
        ) DESC NULLS LAST
        LIMIT 100`
  );
  return rows.map((r) => ({
    userId: r.user_id,
    topupsMicro: Number(r.topups),
    compedMicro: Number(r.comped),
    promoMicro: Number(r.promo),
    spentMicro: Number(r.spent),
    marginMicro: Number(r.margin),
    turns: Number(r.turns),
    balanceMicro: Number(r.balance),
  }));
}

/** Platform-wide billing observability — aggregates the whole ledger. Admin only
 * (callers gate). Money figures are µUSD. `sinceDays` windows the financial flow
 * stats, daily series, and breakdowns (0 = all time); liability is always the
 * current point-in-time snapshot. */
export async function getPlatformStats(sinceDays = 30): Promise<PlatformStats> {

  // Windowed rows share one predicate. make_interval keeps the bound parameterised.
  // The DISPLAY clock (lib/now.ts): these windows only shape the dashboard.
  const now = new Date(displayNowMs()).toISOString();
  const win = sinceDays > 0 ? sql` AND created_at >= ${now}::timestamptz - make_interval(days => ${sinceDays})` : sql``;
  const winOnly = sinceDays > 0 ? sql` WHERE created_at >= ${now}::timestamptz - make_interval(days => ${sinceDays})` : sql``;

  const totalsQ = db.execute<{
    topups: string;
    comped: string;
    promo_granted: string;
    promo_reversed: string;
    spent: string;
    promo_funded: string;
    provider_cost: string;
    margin: string;
    refunded: string;
  }>(
    sql`SELECT
          ${sql.raw(topupsMicroSql())} AS topups,
          COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source = 'admin'), 0) AS comped,
          ${sql.raw(promoGrantedMicroSql())} AS promo_granted,
          ${sql.raw(promoReversedMicroSql())} AS promo_reversed,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
          ${sql.raw(promoFundedMicroSql())} AS promo_funded,
          ${sql.raw(costMicroSql())} AS provider_cost,
          ${sql.raw(marginMicroSql())} AS margin,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind IN ('refund','chargeback')), 0) AS refunded
        FROM wallet_ledger WHERE TRUE${win}`
  );

  // Liability is a current snapshot — never windowed. Promo-outstanding is the
  // unspent, unexpired remainder across grants (the giveaway share of liability).
  const liabilityQ = db.execute<{ liability: string; funded: string }>(
    sql`SELECT COALESCE(SUM(balance_micro), 0) AS liability,
               COUNT(*) FILTER (WHERE balance_micro > 0) AS funded
        FROM wallet`
  );
  const promoOutstandingQ = db.execute<{ outstanding: string }>(
    sql`SELECT COALESCE(SUM(remaining_micro), 0) AS outstanding
          FROM promo_redemption
         WHERE remaining_micro > 0 AND (expires_at IS NULL OR expires_at > now())`
  );

  const dailyQ = db.execute<{ day: Date; added: string; spent: string; margin: string }>(
    sql`SELECT date_trunc('day', created_at) AS day,
          ${sql.raw(topupsMicroSql())} AS added,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
          ${sql.raw(marginMicroSql())} AS margin
        FROM wallet_ledger${winOnly}
        GROUP BY 1 ORDER BY 1`
  );

  // Breakdowns: group inference debits by a meta key (bound as a param — it's a
  // fixed internal key, never user input). revenue = charged (gross), cost = base
  // cost, margin = CASH margin (marginMicroSql) — all over the SAME priced-debit subset. (Before margin-sql.ts the revenue leg
  // here summed ALL debits while the cost leg summed only priced ones, so this
  // margin was a subtraction across two subsets; the WHERE below already pins
  // kind = 'debit', so the shared predicate only adds the missing base-cost leg.)
  const breakdown = (metaKey: string) =>
    db.execute<{ key: string; revenue: string; cost: string; margin: string; turns: string }>(
      sql`SELECT meta->>${metaKey} AS key,
            ${sql.raw(revenueMicroSql())} AS revenue,
            ${sql.raw(costMicroSql())} AS cost,
            ${sql.raw(marginMicroSql())} AS margin,
            COUNT(*) AS turns
          FROM wallet_ledger
          WHERE kind = 'debit' AND meta ? ${metaKey}${win}
          GROUP BY 1 ORDER BY revenue DESC LIMIT 20`
    );

  const [totals, liability, promoOutstanding, daily, models, characters] = await Promise.all([
    totalsQ,
    liabilityQ,
    promoOutstandingQ,
    dailyQ,
    breakdown("model"),
    breakdown("characterId"),
  ]);

  const t = totals.rows[0];
  const toBreakdown = (rows: Array<{ key: string; revenue: string; cost: string; margin: string; turns: string }>): Breakdown[] =>
    rows.map((r) => ({
      key: r.key,
      revenueMicro: Number(r.revenue),
      costMicro: Number(r.cost),
      marginMicro: Number(r.margin),
      turns: Number(r.turns),
    }));

  return {
    sinceDays,
    topupsMicro: reqNum(t?.topups, "topups"),
    compedMicro: reqNum(t?.comped, "comped"),
    promoGrantedMicro: reqNum(t?.promo_granted, "promo_granted"),
    promoReversedMicro: reqNum(t?.promo_reversed, "promo_reversed"),
    promoOutstandingMicro: reqNum(promoOutstanding.rows[0]?.outstanding, "outstanding"),
    spentMicro: reqNum(t?.spent, "spent"),
    promoFundedMicro: reqNum(t?.promo_funded, "promo_funded"),
    providerCostMicro: reqNum(t?.provider_cost, "provider_cost"),
    marginMicro: reqNum(t?.margin, "margin"),
    refundedMicro: reqNum(t?.refunded, "refunded"),
    liabilityMicro: reqNum(liability.rows[0]?.liability, "liability"),
    fundedWallets: reqNum(liability.rows[0]?.funded, "funded"),
    daily: daily.rows.map((r) => ({
      day: (r.day instanceof Date ? r.day : new Date(r.day)).toISOString().slice(0, 10),
      addedMicro: Number(r.added),
      spentMicro: Number(r.spent),
      marginMicro: Number(r.margin),
    })),
    topModels: toBreakdown(models.rows),
    topCharacters: toBreakdown(characters.rows),
  };
}
