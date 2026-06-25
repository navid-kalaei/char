// Prepaid wallet — the billing source of truth. All money math is in µUSD
// (integer micro-USD; see lib/usage-pricing MICRO_PER_USD). Every mutation runs
// inside a transaction that takes a row lock on the user's `wallet` row
// (SELECT … FOR UPDATE), so concurrent turns/top-ups can't double-spend or
// race the balance. The append-only `wallet_ledger` is authoritative; the
// `wallet.balance_micro` column is a cache updated in the SAME transaction as
// every ledger insert, so it always equals SUM(ledger.amount_micro).
//
// Reserves (wallet_reserve) are the pre-flight gate: before a managed turn
// starts we hold its MAXIMUM possible cost so it can always finish; after the
// turn we debit the ACTUAL cost and the hold stops counting against available
// balance. A started stream is therefore never cut off mid-way.

import { randomUUID } from "crypto";
import { z } from "zod";
import { sql, and, desc, eq, lt, inArray, isNull, type SQL } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import {
  db,
  wallet as walletTable,
  walletLedger,
  walletReserve,
  clawbackReview,
} from "../../db/index";
import { parseOrThrow } from "../validation";

// Drizzle transaction handle — the query-builder surface scoped to the open
// transaction. Derived from db.transaction's callback so we don't depend on
// drizzle-orm's internal generic types.
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Ledger metadata is free-form per entry type (Stripe ids, model, admin note);
// the backstop only enforces it's a JSON object, preserving all keys.
const LedgerMetaSchema = z.record(z.string(), z.unknown());

/** How long a held reserve may live before the lazy sweep expires it. Must be
 * comfortably longer than the longest possible turn so a real in-flight stream
 * is never swept out from under itself. */
const RESERVE_TTL = "10 minutes";

/** The kinds a `wallet_ledger` row can take. Single source of truth — the
 * `LedgerKind` union is derived from these values. Use these at JS expression
 * sites (e.g. `applyLedger(..., LEDGER_KIND.DEBIT, ...)`). Note: raw-SQL
 * `FILTER (WHERE kind = 'debit')` predicates keep the literal in the SQL text —
 * a const can't substitute into a query string, and the column is already
 * type-checked at every write through this union. */
const LEDGER_KIND = {
  CREDIT: "credit",
  DEBIT: "debit",
  REFUND: "refund",
  CHARGEBACK: "chargeback",
  ADJUSTMENT: "adjustment",
} as const;
export type LedgerKind = (typeof LEDGER_KIND)[keyof typeof LEDGER_KIND];

export interface LedgerEntry {
  id: string;
  userId: string;
  kind: LedgerKind;
  amountMicro: number; // signed: credit/refund/adjustment +, debit/chargeback −
  balanceAfterMicro: number;
  source: string | null;
  refId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export interface BalanceView {
  balanceMicro: number;
  heldMicro: number;
  availableMicro: number;
  currency: string;
}

interface ReserveOk {
  ok: true;
  reserveId: string;
  maxCostMicro: number;
}
interface ReserveBlocked {
  ok: false;
  reason: "insufficient_credit" | "unpriced_model";
  requiredMicro: number;
  availableMicro: number;
}
export type ReserveResult = ReserveOk | ReserveBlocked;

// --- low-level helpers ------------------------------------------------------

/** Run `fn` with the user's wallet row created-if-absent and LOCKED for the
 * transaction. Commits on success, rolls back on throw. `fn` receives the live
 * client and the current balance (µUSD). */
async function withWalletLock<T>(
  userId: string,
  fn: (tx: Tx, balanceMicro: number) => Promise<T>
): Promise<T> {
  // db.transaction handles BEGIN / COMMIT / ROLLBACK + connection release.
  return db.transaction(async (tx) => {
    // Create the wallet row if this is the user's first touch, then lock it.
    await tx.insert(walletTable).values({ userId }).onConflictDoNothing();
    // FOR UPDATE row lock has no query-builder form — kept raw, run via the tx.
    const { rows } = await tx.execute<{ balance_micro: string }>(
      sql`SELECT balance_micro FROM wallet WHERE user_id = ${userId} FOR UPDATE`
    );
    const balanceMicro = Number(rows[0]?.balance_micro ?? 0);
    return fn(tx, balanceMicro);
  });
}

/** Insert one ledger entry and bump the balance cache, INSIDE an existing locked
 * transaction. Idempotent on (source, refId): if that pair already produced a
 * row, this is a no-op and returns applied:false (the caller already credited/
 * debited for this event). `currentBalance` must be the locked balance. */
async function applyLedger(
  tx: Tx,
  userId: string,
  currentBalance: number,
  kind: LedgerKind,
  amountMicro: number,
  opts: { source?: string | null; refId?: string | null; meta?: Record<string, unknown> | null }
): Promise<{ applied: boolean; newBalance: number }> {
  const newBalance = currentBalance + amountMicro;
  const inserted = await tx
    .insert(walletLedger)
    .values({
      id: randomUUID(),
      userId,
      kind,
      amountMicro,
      balanceAfterMicro: newBalance,
      source: opts.source ?? null,
      refId: opts.refId ?? null,
      // jsonb column — Drizzle serializes the object (no manual JSON.stringify).
      meta: opts.meta ? parseOrThrow(LedgerMetaSchema, opts.meta, "wallet_ledger.meta") : null,
    })
    // Partial-arbiter idempotency: ON CONFLICT (source, ref_id) WHERE ref_id IS NOT NULL.
    .onConflictDoNothing({
      target: [walletLedger.source, walletLedger.refId],
      where: sql`ref_id IS NOT NULL`,
    })
    .returning({ id: walletLedger.id });
  if (inserted.length === 0) {
    // (source, refId) already applied — leave the balance untouched.
    return { applied: false, newBalance: currentBalance };
  }
  await tx
    .update(walletTable)
    .set({ balanceMicro: newBalance, updatedAt: sql`now()` })
    .where(eq(walletTable.userId, userId));
  return { applied: true, newBalance };
}

// --- reads ------------------------------------------------------------------

/**
 * Coerce a money/count aggregate to a finite number, THROWING on a missing or
 * non-numeric value. The headline figures below come from raw-SQL aggregates
 * (FILTER / SUM / window) whose row types are asserted, not compiler-checked — so
 * a renamed/dropped column would otherwise read back as undefined → NaN → a
 * silent 0 on the admin money dashboards. This turns that drift into a loud fail.
 */
function reqNum(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) {
    throw new Error(`wallet: aggregate "${field}" is not a finite number (${String(v)})`);
  }
  return n;
}

export async function getBalance(userId: string): Promise<BalanceView> {
  const walletRows = await db
    .select({ balanceMicro: walletTable.balanceMicro, currency: walletTable.currency })
    .from(walletTable)
    .where(eq(walletTable.userId, userId));
  const balanceMicro = Number(walletRows[0]?.balanceMicro ?? 0);
  const currency = walletRows[0]?.currency ?? "USD";
  const heldRows = await db
    .select({ held: sql<string>`COALESCE(SUM(amount_micro), 0)` })
    .from(walletReserve)
    .where(and(eq(walletReserve.userId, userId), eq(walletReserve.status, "held")));
  const heldMicro = Number(heldRows[0]?.held ?? 0);
  return { balanceMicro, heldMicro, availableMicro: balanceMicro - heldMicro, currency };
}

export async function getLedger(
  userId: string,
  opts: { limit?: number; offset?: number } = {}
): Promise<LedgerEntry[]> {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const rows = await db
    .select()
    .from(walletLedger)
    .where(eq(walletLedger.userId, userId))
    .orderBy(desc(walletLedger.createdAt), desc(walletLedger.id))
    .limit(limit)
    .offset(offset);
  return rows.map(
    (r): LedgerEntry => ({
      id: r.id,
      userId: r.userId,
      kind: r.kind,
      amountMicro: r.amountMicro,
      balanceAfterMicro: r.balanceAfterMicro,
      source: r.source,
      refId: r.refId,
      meta: r.meta,
      // created_at is string-mode in the schema.
      createdAt: r.createdAt,
    })
  );
}

export interface LedgerStats {
  /** Total ever added (top-up credits + positive admin adjustments), µUSD. */
  addedMicro: number;
  /** Total ever spent on inference (debits), µUSD. */
  spentMicro: number;
  /** Total clawed back (refunds + chargebacks + negative adjustments), µUSD. */
  clawedBackMicro: number;
  /** Total ledger entries. */
  count: number;
  /** Timestamp of the most recent entry, or null. */
  lastAt: string | null;
}

/** Lifetime totals for a user, aggregated across ALL ledger rows (not just a
 * page). Buckets by kind so the UI can show added / spent / clawed-back. */
export async function getLedgerStats(userId: string): Promise<LedgerStats> {
  const { rows } = await db.execute<{
    added: string;
    spent: string;
    clawed: string;
    count: string;
    last_at: Date | null;
  }>(
    sql`SELECT
          COALESCE(SUM(amount_micro) FILTER (WHERE kind IN ('credit','adjustment') AND amount_micro > 0), 0) AS added,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
          COALESCE(-SUM(amount_micro) FILTER (WHERE amount_micro < 0 AND kind <> 'debit'), 0) AS clawed,
          COUNT(*) AS count,
          MAX(created_at) AS last_at
        FROM wallet_ledger WHERE user_id = ${userId}`
  );
  const r = rows[0];
  return {
    addedMicro: reqNum(r?.added, "added"),
    spentMicro: reqNum(r?.spent, "spent"),
    clawedBackMicro: reqNum(r?.clawed, "clawed"),
    count: reqNum(r?.count, "count"),
    lastAt: r?.last_at ? (r.last_at instanceof Date ? r.last_at.toISOString() : String(r.last_at)) : null,
  };
}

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
  chargebacks30dMicro: number;
  refunds30dMicro: number;
  chargebacks30dCount: number;
  refunds30dCount: number;
  unreviewedClawbacks: number;
}

/** Headline risk numbers for the admin dashboard. */
export async function getRiskCounts(): Promise<RiskCounts> {
  const [wallets, claw] = await Promise.all([
    db.execute<{ n: string; debt: string }>(
      sql`SELECT COUNT(*) AS n, COALESCE(-SUM(balance_micro), 0) AS debt
            FROM wallet WHERE balance_micro < 0`
    ),
    db.execute<{ cb_amt: string; rf_amt: string; cb_n: string; rf_n: string; unreviewed: string }>(
      sql`SELECT
            COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind='chargeback' AND l.created_at > now() - interval '30 days'), 0) AS cb_amt,
            COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind='refund' AND l.created_at > now() - interval '30 days'), 0) AS rf_amt,
            COUNT(*) FILTER (WHERE l.kind='chargeback' AND l.created_at > now() - interval '30 days') AS cb_n,
            COUNT(*) FILTER (WHERE l.kind='refund' AND l.created_at > now() - interval '30 days') AS rf_n,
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

/** Mark a refund/chargeback (keyed by its ledger (source, ref_id)) reviewed by an
 * admin. Idempotent upsert — re-reviewing updates the reviewer/note/timestamp. */
export async function markClawbackReviewed(args: {
  source: string;
  refId: string;
  reviewedBy: string;
  note?: string | null;
}): Promise<{ ok: boolean }> {
  await db
    .insert(clawbackReview)
    .values({ source: args.source, refId: args.refId, reviewedBy: args.reviewedBy, note: args.note ?? null })
    .onConflictDoUpdate({
      target: [clawbackReview.source, clawbackReview.refId],
      set: { reviewedBy: args.reviewedBy, reviewedAt: sql`now()`, note: args.note ?? null },
    });
  return { ok: true };
}

export interface Breakdown {
  /** Group key — model id, or character id. */
  key: string;
  /** Revenue charged to users for this group (µUSD). */
  revenueMicro: number;
  /** Provider cost for this group (µUSD). */
  costMicro: number;
  /** Margin = revenue − cost (µUSD). */
  marginMicro: number;
  /** Number of billed turns. */
  turns: number;
}

export interface PlatformStats {
  /** Window applied (days); 0 = all time. */
  sinceDays: number;
  /** Real money users paid in (Stripe/PayPal credits), µUSD. Windowed. */
  topupsMicro: number;
  /** Credit comped by admins (not real revenue), µUSD. Windowed. */
  compedMicro: number;
  /** Total spent on inference across all users (revenue), µUSD. Windowed. */
  spentMicro: number;
  /** What char paid providers for that inference (COGS), µUSD. Windowed. */
  providerCostMicro: number;
  /** Gross margin on inference = revenue − COGS over rows with a base cost. Windowed. */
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
  /** Real money paid in (Stripe/PayPal) within the window, µUSD. */
  topupsMicro: number;
  /** Credit comped by admins within the window, µUSD. */
  compedMicro: number;
  /** Spent on inference within the window, µUSD. */
  spentMicro: number;
  /** Margin earned on that spend within the window, µUSD. */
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
  const win = sinceDays > 0 ? sql` AND l.created_at >= now() - make_interval(days => ${sinceDays})` : sql``;
  const { rows } = await db.execute<{
    user_id: string;
    topups: string;
    comped: string;
    spent: string;
    margin: string;
    turns: string;
    balance: string;
  }>(
    sql`SELECT l.user_id,
          COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source IN ('stripe','paypal')), 0) AS topups,
          COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source = 'admin'), 0) AS comped,
          COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit'), 0) AS spent,
          COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit' AND l.meta ? 'baseCostMicro'), 0)
            - COALESCE( SUM((l.meta->>'baseCostMicro')::bigint) FILTER (WHERE l.kind = 'debit' AND l.meta ? 'baseCostMicro'), 0) AS margin,
          COUNT(*) FILTER (WHERE l.kind = 'debit') AS turns,
          COALESCE(MAX(w.balance_micro), 0) AS balance
        FROM wallet_ledger l
        LEFT JOIN wallet w ON w.user_id = l.user_id
        WHERE TRUE${win}
        GROUP BY l.user_id
        ORDER BY (
          COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source IN ('stripe','paypal')), 0)
          - SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit')
        ) DESC NULLS LAST
        LIMIT 100`
  );
  return rows.map((r) => ({
    userId: r.user_id,
    topupsMicro: Number(r.topups),
    compedMicro: Number(r.comped),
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
  const win = sinceDays > 0 ? sql` AND created_at >= now() - make_interval(days => ${sinceDays})` : sql``;
  const winOnly = sinceDays > 0 ? sql` WHERE created_at >= now() - make_interval(days => ${sinceDays})` : sql``;

  const totalsQ = db.execute<{
    topups: string;
    comped: string;
    spent: string;
    provider_cost: string;
    revenue_with_base: string;
    refunded: string;
  }>(
    sql`SELECT
          COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source IN ('stripe','paypal')), 0) AS topups,
          COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source = 'admin'), 0) AS comped,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
          COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0) AS provider_cost,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0) AS revenue_with_base,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind IN ('refund','chargeback')), 0) AS refunded
        FROM wallet_ledger WHERE TRUE${win}`
  );

  // Liability is a current snapshot — never windowed.
  const liabilityQ = db.execute<{ liability: string; funded: string }>(
    sql`SELECT COALESCE(SUM(balance_micro), 0) AS liability,
               COUNT(*) FILTER (WHERE balance_micro > 0) AS funded
        FROM wallet`
  );

  const dailyQ = db.execute<{ day: Date; added: string; spent: string; margin: string }>(
    sql`SELECT date_trunc('day', created_at) AS day,
          COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source IN ('stripe','paypal')), 0) AS added,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0)
            - COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0) AS margin
        FROM wallet_ledger${winOnly}
        GROUP BY 1 ORDER BY 1`
  );

  // Breakdowns: group inference debits by a meta key (bound as a param — it's a
  // fixed internal key, never user input). revenue = charged, cost = base cost.
  const breakdown = (metaKey: string) =>
    db.execute<{ key: string; revenue: string; cost: string; turns: string }>(
      sql`SELECT meta->>${metaKey} AS key,
            COALESCE(-SUM(amount_micro), 0) AS revenue,
            COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE meta ? 'baseCostMicro'), 0) AS cost,
            COUNT(*) AS turns
          FROM wallet_ledger
          WHERE kind = 'debit' AND meta ? ${metaKey}${win}
          GROUP BY 1 ORDER BY revenue DESC LIMIT 20`
    );

  const [totals, liability, daily, models, characters] = await Promise.all([
    totalsQ,
    liabilityQ,
    dailyQ,
    breakdown("model"),
    breakdown("characterId"),
  ]);

  const t = totals.rows[0];
  const providerCostMicro = reqNum(t?.provider_cost, "provider_cost");
  const revenueWithBase = reqNum(t?.revenue_with_base, "revenue_with_base");
  const toBreakdown = (rows: Array<{ key: string; revenue: string; cost: string; turns: string }>): Breakdown[] =>
    rows.map((r) => {
      const revenueMicro = Number(r.revenue);
      const costMicro = Number(r.cost);
      return {
        key: r.key,
        revenueMicro,
        costMicro,
        marginMicro: revenueMicro - costMicro,
        turns: Number(r.turns),
      };
    });

  return {
    sinceDays,
    topupsMicro: reqNum(t?.topups, "topups"),
    compedMicro: reqNum(t?.comped, "comped"),
    spentMicro: reqNum(t?.spent, "spent"),
    providerCostMicro,
    marginMicro: revenueWithBase - providerCostMicro,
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

// --- pre-flight reserve gate ------------------------------------------------

/**
 * Atomically gate + reserve a managed turn. Holds `maxCostMicro` against the
 * balance so concurrent turns can't double-spend it, and blocks (no hold, ok:
 * false) when available < maxCost. The wallet row lock serialises concurrent
 * gate checks, so two turns can never both pass on the same funds.
 *
 * `priceKnown` false + caller can't fall back to a provider-reported cost ⇒
 * pass unpriced:true to refuse rather than guess (fail safe). Managed inference
 * is always OpenRouter (reports exact cost at settle), so unpriced is normally
 * false and we reserve the conservative UNKNOWN-table ceiling.
 */
export async function reserveForTurn(args: {
  userId: string;
  maxCostMicro: number;
  priceKnown: boolean;
  unpriced?: boolean;
  model?: string | null;
  chatId?: string | null;
}): Promise<ReserveResult> {
  const { userId, maxCostMicro, model = null, chatId = null } = args;
  return withWalletLock(userId, async (tx, balanceMicro) => {
    // Lazy crash-recovery: expire holds older than the TTL so a process that
    // died mid-turn doesn't lock funds forever. Runs under the wallet lock.
    await tx
      .update(walletReserve)
      .set({ status: "expired" })
      .where(
        and(
          eq(walletReserve.userId, userId),
          eq(walletReserve.status, "held"),
          lt(walletReserve.createdAt, sql`now() - ${RESERVE_TTL}::interval`)
        )
      );
    if (args.unpriced) {
      return {
        ok: false as const,
        reason: "unpriced_model" as const,
        requiredMicro: maxCostMicro,
        availableMicro: 0,
      };
    }
    const held = await tx
      .select({ held: sql<string>`COALESCE(SUM(amount_micro), 0)` })
      .from(walletReserve)
      .where(and(eq(walletReserve.userId, userId), eq(walletReserve.status, "held")));
    const heldMicro = Number(held[0]?.held ?? 0);
    const availableMicro = balanceMicro - heldMicro;
    if (availableMicro < maxCostMicro) {
      return {
        ok: false as const,
        reason: "insufficient_credit" as const,
        requiredMicro: maxCostMicro,
        availableMicro,
      };
    }
    const reserveId = randomUUID();
    await tx.insert(walletReserve).values({
      id: reserveId,
      userId,
      amountMicro: maxCostMicro,
      model,
      chatId,
      status: "held",
    });
    return { ok: true as const, reserveId, maxCostMicro };
  });
}

/**
 * Settle a turn: mark the reserve settled (releasing the unused portion of the
 * hold) and debit the ACTUAL cost. Idempotent and leak-proof:
 *  - Debits a hold that is still `held` OR was already `expired` by the lazy
 *    sweep (a generation that ran past RESERVE_TTL still produced output and
 *    cost char money upstream — it MUST be charged, else it's free inference).
 *  - A `released` reserve (errored/empty turn, intentionally not charged) and an
 *    already-`settled` one are skipped → no debit.
 *  - The ledger's unique (source, ref_id) = ('inference', reserveId) makes a
 *    replayed settle a no-op, so we never double-charge.
 * A swept-then-settled turn may take the balance one turn negative (another turn
 * could have used the freed hold); that's bounded — the gate then blocks.
 */
export async function settleTurn(args: {
  userId: string;
  reserveId: string;
  actualCostMicro: number;
  meta?: Record<string, unknown> | null;
}): Promise<{ debited: boolean }> {
  const { userId, reserveId, actualCostMicro, meta = null } = args;
  return withWalletLock(userId, async (tx, balanceMicro) => {
    const upd = await tx
      .update(walletReserve)
      .set({ status: "settled", settledAt: sql`now()` })
      .where(
        and(
          eq(walletReserve.id, reserveId),
          eq(walletReserve.userId, userId),
          inArray(walletReserve.status, ["held", "expired"])
        )
      )
      .returning({ id: walletReserve.id });
    if (upd.length === 0) {
      // Reserve already settled or intentionally released → no debit.
      return { debited: false };
    }
    const cost = Math.max(0, Math.round(actualCostMicro));
    if (cost === 0) return { debited: false };
    const { applied } = await applyLedger(tx, userId, balanceMicro, LEDGER_KIND.DEBIT, -cost, {
      source: "inference",
      refId: reserveId,
      meta,
    });
    return { debited: applied };
  });
}

/**
 * Persist the metered settle inputs onto the reserve row in ONE awaited write,
 * to be called BEFORE the fire-and-forget settleTurn. This decouples "what to
 * charge" (durable the instant it's known, committed on its own) from "perform
 * the debit" (which may fail after the stream has already closed). If that debit
 * never lands — a post-stream DB hiccup, a process restart — reconcileUnsettled-
 * Reserves finishes the turn EXACTLY from these values rather than guessing.
 *
 * Scoped to a still-open reserve (held OR TTL-expired-but-not-settled); a no-op
 * once the reserve has been settled/released. Cheap single-row update, no lock
 * needed (it only writes columns the settle path reads, never the balance).
 */
export async function recordSettleInputs(args: {
  userId: string;
  reserveId: string;
  actualCostMicro: number;
  meta?: Record<string, unknown> | null;
}): Promise<void> {
  const { userId, reserveId, meta = null } = args;
  const cost = Math.max(0, Math.round(args.actualCostMicro));
  await db
    .update(walletReserve)
    // settle_meta is jsonb — Drizzle serializes the object (no manual stringify).
    .set({ actualCostMicro: cost, settleMeta: meta })
    .where(
      and(
        eq(walletReserve.id, reserveId),
        eq(walletReserve.userId, userId),
        inArray(walletReserve.status, ["held", "expired"]),
        isNull(walletReserve.settledAt)
      )
    );
}

export interface ReconcileResult {
  /** Un-settled holds past the grace window that were examined. */
  scanned: number;
  /** Leaked-but-metered turns finished via settleTurn (a debit landed). */
  reconciled: number;
  /** Un-metered (no output recorded) holds released without a charge. */
  abandoned: number;
  /** Total newly debited across reconciled turns, µUSD. */
  debitedMicro: number;
}

/**
 * Reconcile leaked reserves — the sweep that closes the fire-and-forget settle
 * revenue hole (the in-process settle in chat/route.ts is `void`-fired after the
 * stream closes, so a DB failure there bills nothing and nothing retries it).
 *
 *  - A hold with a recorded `actual_cost_micro` whose settle never debited is
 *    finished via settleTurn (idempotent on the ledger's (source, ref_id), so a
 *    settle that secretly half-succeeded — or a second sweep — never double-charges).
 *  - A hold with NO recorded cost older than `abandonMinutes` left no metered
 *    output (errored/aborted before meterTurn) → released without a charge and
 *    logged, the only un-recoverable case (the rare double-write failure).
 *
 * `graceMinutes` must exceed the longest real turn (cf. RESERVE_TTL) so an
 * in-flight stream is never reconciled out from under itself. All time math is
 * DB-side (no app/DB clock-skew). Reads outside the per-user lock; settleTurn /
 * the abandon update re-check status atomically, so a turn that settles
 * concurrently just no-ops here.
 */
export async function reconcileUnsettledReserves(
  opts: { graceMinutes?: number; abandonMinutes?: number; limit?: number } = {}
): Promise<ReconcileResult> {
  const grace = Math.max(1, opts.graceMinutes ?? 15);
  const abandon = Math.max(grace, opts.abandonMinutes ?? 60);
  const limit = Math.min(1000, Math.max(1, opts.limit ?? 500));
  const { rows } = await db.execute<{
    id: string;
    user_id: string;
    actual_cost_micro: string | null;
    settle_meta: Record<string, unknown> | null;
    abandonable: boolean;
  }>(
    sql`SELECT id, user_id, actual_cost_micro, settle_meta,
               (created_at < now() - make_interval(mins => ${abandon})) AS abandonable
          FROM wallet_reserve
         WHERE status IN ('held', 'expired') AND settled_at IS NULL
           AND created_at < now() - make_interval(mins => ${grace})
         ORDER BY created_at ASC
         LIMIT ${limit}`
  );

  let reconciled = 0;
  let abandoned = 0;
  let debitedMicro = 0;
  for (const r of rows) {
    if (r.actual_cost_micro != null) {
      const cost = Number(r.actual_cost_micro);
      const { debited } = await settleTurn({
        userId: r.user_id,
        reserveId: r.id,
        actualCostMicro: cost,
        meta: r.settle_meta,
      });
      if (debited) {
        reconciled++;
        debitedMicro += cost;
        console.warn(
          `[billing] reconciled leaked settle reserve=${r.id} user=${r.user_id} debited=${cost}µUSD`
        );
      }
    } else if (r.abandonable) {
      // No metered output ever recorded and well past the longest turn — mark
      // terminal so it stops re-surfacing. Guarded on actual_cost_micro IS NULL
      // so a metered turn that raced in is never abandoned.
      const res = await db
        .update(walletReserve)
        .set({ status: "released", settledAt: sql`now()` })
        .where(
          and(
            eq(walletReserve.id, r.id),
            inArray(walletReserve.status, ["held", "expired"]),
            isNull(walletReserve.actualCostMicro)
          )
        )
        .returning({ id: walletReserve.id });
      if (res.length > 0) {
        abandoned++;
        console.warn(
          `[billing] abandoned un-metered reserve=${r.id} user=${r.user_id} (no output recorded)`
        );
      }
    }
  }
  return { scanned: rows.length, reconciled, abandoned, debitedMicro };
}

/**
 * Reserve-less debit — for managed inference that wasn't pre-flight gated on its
 * own (the summariser, which rides along with a turn the user already passed the
 * gate for). Idempotent on (source, refId). May take the balance slightly
 * negative; bounded and accepted (see plan).
 */
export async function debit(args: {
  userId: string;
  amountMicro: number;
  source: string;
  refId: string;
  meta?: Record<string, unknown> | null;
}): Promise<{ applied: boolean; balanceMicro: number }> {
  const { userId, source, refId, meta = null } = args;
  const cost = Math.max(0, Math.round(args.amountMicro));
  return withWalletLock(userId, async (tx, balanceMicro) => {
    if (cost === 0) return { applied: false, balanceMicro };
    const { applied, newBalance } = await applyLedger(
      tx,
      userId,
      balanceMicro,
      LEDGER_KIND.DEBIT,
      -cost,
      { source, refId, meta }
    );
    return { applied, balanceMicro: newBalance };
  });
}

/** Release a hold without debiting — for a managed turn that errored before it
 * produced (or billed) any output. Idempotent. */
export async function releaseReserve(userId: string, reserveId: string): Promise<void> {
  await withWalletLock(userId, async (tx) => {
    await tx
      .update(walletReserve)
      .set({ status: "released", settledAt: sql`now()` })
      .where(
        and(
          eq(walletReserve.id, reserveId),
          eq(walletReserve.userId, userId),
          eq(walletReserve.status, "held")
        )
      );
  });
}

// --- credits & adjustments --------------------------------------------------

/**
 * Credit the wallet from settled funds (a top-up webhook) or an admin grant.
 * Idempotent on (source, refId): replaying the same webhook event credits once.
 * Returns whether this call actually applied (false = duplicate, already credited).
 */
export async function credit(args: {
  userId: string;
  amountMicro: number;
  source: string; // 'stripe' | 'admin' | 'paypal'
  refId: string; // event id / topup id / admin action id — required for idempotency
  kind?: Extract<LedgerKind, "credit" | "adjustment">;
  meta?: Record<string, unknown> | null;
}): Promise<{ applied: boolean; balanceMicro: number }> {
  const { userId, source, refId, kind = LEDGER_KIND.CREDIT, meta = null } = args;
  const amount = Math.max(0, Math.round(args.amountMicro));
  return withWalletLock(userId, async (tx, balanceMicro) => {
    const { applied, newBalance } = await applyLedger(
      tx,
      userId,
      balanceMicro,
      kind,
      amount,
      { source, refId, meta }
    );
    return { applied, balanceMicro: newBalance };
  });
}

/**
 * Signed adjustment — admin comp/correction, refund clawback, chargeback. A
 * negative amount debits (may take the balance negative, which is allowed and
 * surfaced to admins). Idempotent on (source, refId).
 */
export async function adjust(args: {
  userId: string;
  amountMicro: number; // signed
  kind: Extract<LedgerKind, "adjustment" | "refund" | "chargeback">;
  source: string;
  refId: string;
  meta?: Record<string, unknown> | null;
}): Promise<{ applied: boolean; balanceMicro: number }> {
  const { userId, kind, source, refId, meta = null } = args;
  const amount = Math.round(args.amountMicro);
  return withWalletLock(userId, async (tx, balanceMicro) => {
    const { applied, newBalance } = await applyLedger(
      tx,
      userId,
      balanceMicro,
      kind,
      amount,
      { source, refId, meta }
    );
    return { applied, balanceMicro: newBalance };
  });
}

/**
 * Claw back ONLY the not-yet-clawed portion of a refund/chargeback for a charge.
 * Stripe's `amount_refunded` is CUMULATIVE per charge, and each partial refund is
 * a distinct webhook event (distinct event.id) — so clawing the cumulative amount
 * on every event double-counts. We instead sum what we've already clawed for this
 * charge (refund + chargeback ledger rows tagged with the same `meta.chargeId`)
 * and debit only the delta. Idempotent on (source, refId): replaying one event is
 * a no-op via the ledger's unique key, and the delta never exceeds the cumulative.
 */
export async function clawbackForCharge(args: {
  userId: string;
  chargeId: string;
  cumulativeClawMicro: number; // total that SHOULD be clawed for this charge so far
  kind: Extract<LedgerKind, "refund" | "chargeback">;
  source: string;
  refId: string;
  meta?: Record<string, unknown> | null;
}): Promise<{ applied: boolean; clawedMicro: number; balanceMicro: number }> {
  const { userId, chargeId, kind, source, refId, meta = null } = args;
  const cumulative = Math.max(0, Math.round(args.cumulativeClawMicro));
  return withWalletLock(userId, async (tx, balanceMicro) => {
    // meta->>'chargeId' JSON extraction kept as a raw sql predicate.
    const prior = await tx
      .select({ clawed: sql<string>`COALESCE(-SUM(amount_micro), 0)` })
      .from(walletLedger)
      .where(
        and(
          eq(walletLedger.userId, userId),
          inArray(walletLedger.kind, [LEDGER_KIND.REFUND, LEDGER_KIND.CHARGEBACK]),
          sql`meta->>'chargeId' = ${chargeId}`
        )
      );
    const priorMicro = Number(prior[0]?.clawed ?? 0);
    const deltaMicro = cumulative - priorMicro;
    if (deltaMicro <= 0) return { applied: false, clawedMicro: 0, balanceMicro };
    const { applied, newBalance } = await applyLedger(
      tx,
      userId,
      balanceMicro,
      kind,
      -deltaMicro,
      { source, refId, meta: { ...(meta ?? {}), chargeId } }
    );
    return { applied, clawedMicro: applied ? deltaMicro : 0, balanceMicro: newBalance };
  });
}

/** Verify the accuracy invariant for a user: cached balance == SUM(ledger).
 * Exposed for tests and an admin integrity check. */
export async function verifyBalanceInvariant(
  userId: string
): Promise<{ ok: boolean; cached: number; summed: number }> {
  const { rows } = await db.execute<{ cached: string | null; summed: string | null }>(
    sql`SELECT w.balance_micro AS cached,
               (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger l WHERE l.user_id = w.user_id) AS summed
          FROM wallet w WHERE w.user_id = ${userId}`
  );
  const cached = Number(rows[0]?.cached ?? 0);
  const summed = Number(rows[0]?.summed ?? 0);
  return { ok: cached === summed, cached, summed };
}
