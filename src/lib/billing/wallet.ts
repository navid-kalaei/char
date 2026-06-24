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
import type { PoolClient } from "pg";
import { pgPool } from "../auth/db";
import { parseOrThrow } from "../validation";
import { ensureBillingTables } from "./db";

// Ledger metadata is free-form per entry type (Stripe ids, model, admin note);
// the backstop only enforces it's a JSON object, preserving all keys.
const LedgerMetaSchema = z.record(z.string(), z.unknown());

/** How long a held reserve may live before the lazy sweep expires it. Must be
 * comfortably longer than the longest possible turn so a real in-flight stream
 * is never swept out from under itself. */
const RESERVE_TTL = "10 minutes";

export type LedgerKind = "credit" | "debit" | "refund" | "chargeback" | "adjustment";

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

export interface ReserveOk {
  ok: true;
  reserveId: string;
  maxCostMicro: number;
}
export interface ReserveBlocked {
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
  fn: (client: PoolClient, balanceMicro: number) => Promise<T>
): Promise<T> {
  await ensureBillingTables();
  const client = await pgPool.connect();
  try {
    await client.query("BEGIN");
    // Create the wallet row if this is the user's first touch, then lock it.
    await client.query(
      `INSERT INTO wallet (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );
    const { rows } = await client.query<{ balance_micro: string }>(
      `SELECT balance_micro FROM wallet WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );
    const balanceMicro = Number(rows[0]?.balance_micro ?? 0);
    const result = await fn(client, balanceMicro);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Insert one ledger entry and bump the balance cache, INSIDE an existing locked
 * transaction. Idempotent on (source, refId): if that pair already produced a
 * row, this is a no-op and returns applied:false (the caller already credited/
 * debited for this event). `currentBalance` must be the locked balance. */
async function applyLedger(
  client: PoolClient,
  userId: string,
  currentBalance: number,
  kind: LedgerKind,
  amountMicro: number,
  opts: { source?: string | null; refId?: string | null; meta?: Record<string, unknown> | null }
): Promise<{ applied: boolean; newBalance: number }> {
  const newBalance = currentBalance + amountMicro;
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO wallet_ledger
       (id, user_id, kind, amount_micro, balance_after_micro, source, ref_id, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (source, ref_id) WHERE ref_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      userId,
      kind,
      amountMicro,
      newBalance,
      opts.source ?? null,
      opts.refId ?? null,
      opts.meta ? JSON.stringify(parseOrThrow(LedgerMetaSchema, opts.meta, "wallet_ledger.meta")) : null,
    ]
  );
  if (inserted.rowCount === 0) {
    // (source, refId) already applied — leave the balance untouched.
    return { applied: false, newBalance: currentBalance };
  }
  await client.query(
    `UPDATE wallet SET balance_micro = $2, updated_at = now() WHERE user_id = $1`,
    [userId, newBalance]
  );
  return { applied: true, newBalance };
}

// --- reads ------------------------------------------------------------------

export async function getBalance(userId: string): Promise<BalanceView> {
  await ensureBillingTables();
  const wallet = await pgPool.query<{ balance_micro: string; currency: string }>(
    `SELECT balance_micro, currency FROM wallet WHERE user_id = $1`,
    [userId]
  );
  const balanceMicro = Number(wallet.rows[0]?.balance_micro ?? 0);
  const currency = wallet.rows[0]?.currency ?? "USD";
  const held = await pgPool.query<{ held: string }>(
    `SELECT COALESCE(SUM(amount_micro), 0) AS held
       FROM wallet_reserve WHERE user_id = $1 AND status = 'held'`,
    [userId]
  );
  const heldMicro = Number(held.rows[0]?.held ?? 0);
  return { balanceMicro, heldMicro, availableMicro: balanceMicro - heldMicro, currency };
}

export async function getLedger(
  userId: string,
  opts: { limit?: number; offset?: number } = {}
): Promise<LedgerEntry[]> {
  await ensureBillingTables();
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const { rows } = await pgPool.query(
    `SELECT id, user_id, kind, amount_micro, balance_after_micro, source, ref_id, meta, created_at
       FROM wallet_ledger WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );
  return rows.map(
    (r): LedgerEntry => ({
      id: r.id,
      userId: r.user_id,
      kind: r.kind,
      amountMicro: Number(r.amount_micro),
      balanceAfterMicro: Number(r.balance_after_micro),
      source: r.source,
      refId: r.ref_id,
      meta: r.meta,
      createdAt:
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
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
  await ensureBillingTables();
  const { rows } = await pgPool.query<{
    added: string;
    spent: string;
    clawed: string;
    count: string;
    last_at: Date | null;
  }>(
    `SELECT
       COALESCE(SUM(amount_micro) FILTER (WHERE kind IN ('credit','adjustment') AND amount_micro > 0), 0) AS added,
       COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
       COALESCE(-SUM(amount_micro) FILTER (WHERE amount_micro < 0 AND kind <> 'debit'), 0) AS clawed,
       COUNT(*) AS count,
       MAX(created_at) AS last_at
     FROM wallet_ledger WHERE user_id = $1`,
    [userId]
  );
  const r = rows[0];
  return {
    addedMicro: Number(r?.added ?? 0),
    spentMicro: Number(r?.spent ?? 0),
    clawedBackMicro: Number(r?.clawed ?? 0),
    count: Number(r?.count ?? 0),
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
  await ensureBillingTables();
  const lim = Math.min(500, Math.max(1, limit));
  const { rows } = await pgPool.query<{
    user_id: string;
    balance_micro: string;
    chargebacks: string;
    refunds: string;
    last_clawback: Date | null;
  }>(
    `SELECT w.user_id, w.balance_micro,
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
      LIMIT $1`,
    [lim]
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
  await ensureBillingTables();
  const limit = Math.min(500, Math.max(1, opts.limit ?? 200));
  const { rows } = await pgPool.query<{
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
    `SELECT l.id, l.user_id, l.kind, l.amount_micro, l.source, l.ref_id, l.meta, l.created_at,
            r.reviewed_by, r.reviewed_at, r.note
       FROM wallet_ledger l
       LEFT JOIN clawback_review r ON r.source = l.source AND r.ref_id = l.ref_id
      WHERE l.kind IN ('refund','chargeback')
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT $1`,
    [limit]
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
  await ensureBillingTables();
  const [wallets, claw] = await Promise.all([
    pgPool.query<{ n: string; debt: string }>(
      `SELECT COUNT(*) AS n, COALESCE(-SUM(balance_micro), 0) AS debt
         FROM wallet WHERE balance_micro < 0`
    ),
    pgPool.query<{ cb_amt: string; rf_amt: string; cb_n: string; rf_n: string; unreviewed: string }>(
      `SELECT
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
    negativeWalletCount: Number(w?.n ?? 0),
    outstandingDebtMicro: Number(w?.debt ?? 0),
    chargebacks30dMicro: Number(c?.cb_amt ?? 0),
    refunds30dMicro: Number(c?.rf_amt ?? 0),
    chargebacks30dCount: Number(c?.cb_n ?? 0),
    refunds30dCount: Number(c?.rf_n ?? 0),
    unreviewedClawbacks: Number(c?.unreviewed ?? 0),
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
  await ensureBillingTables();
  await pgPool.query(
    `INSERT INTO clawback_review (source, ref_id, reviewed_by, note)
       VALUES ($1, $2, $3, $4)
     ON CONFLICT (source, ref_id)
       DO UPDATE SET reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now(), note = EXCLUDED.note`,
    [args.source, args.refId, args.reviewedBy, args.note ?? null]
  );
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
  await ensureBillingTables();
  const win = sinceDays > 0 ? `AND l.created_at >= now() - make_interval(days => $1)` : "";
  const args = sinceDays > 0 ? [sinceDays] : [];
  const { rows } = await pgPool.query<{
    user_id: string;
    topups: string;
    comped: string;
    spent: string;
    margin: string;
    turns: string;
    balance: string;
  }>(
    `SELECT l.user_id,
       COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source IN ('stripe','paypal')), 0) AS topups,
       COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source = 'admin'), 0) AS comped,
       COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit'), 0) AS spent,
       COALESCE(-SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit' AND l.meta ? 'baseCostMicro'), 0)
         - COALESCE( SUM((l.meta->>'baseCostMicro')::bigint) FILTER (WHERE l.kind = 'debit' AND l.meta ? 'baseCostMicro'), 0) AS margin,
       COUNT(*) FILTER (WHERE l.kind = 'debit') AS turns,
       COALESCE(MAX(w.balance_micro), 0) AS balance
     FROM wallet_ledger l
     LEFT JOIN wallet w ON w.user_id = l.user_id
     WHERE TRUE ${win}
     GROUP BY l.user_id
     ORDER BY (
       COALESCE( SUM(l.amount_micro) FILTER (WHERE l.amount_micro > 0 AND l.source IN ('stripe','paypal')), 0)
       - SUM(l.amount_micro) FILTER (WHERE l.kind = 'debit')
     ) DESC NULLS LAST
     LIMIT 100`,
    args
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
  await ensureBillingTables();

  // Windowed rows share one predicate. make_interval keeps the bound parameterised.
  const win = sinceDays > 0 ? `AND created_at >= now() - make_interval(days => $1)` : "";
  const winOnly = sinceDays > 0 ? `WHERE created_at >= now() - make_interval(days => $1)` : "";
  const args = sinceDays > 0 ? [sinceDays] : [];

  const totalsQ = pgPool.query<{
    topups: string;
    comped: string;
    spent: string;
    provider_cost: string;
    revenue_with_base: string;
    refunded: string;
  }>(
    `SELECT
       COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source IN ('stripe','paypal')), 0) AS topups,
       COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source = 'admin'), 0) AS comped,
       COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
       COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0) AS provider_cost,
       COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0) AS revenue_with_base,
       COALESCE(-SUM(amount_micro) FILTER (WHERE kind IN ('refund','chargeback')), 0) AS refunded
     FROM wallet_ledger WHERE TRUE ${win}`,
    args
  );

  // Liability is a current snapshot — never windowed.
  const liabilityQ = pgPool.query<{ liability: string; funded: string }>(
    `SELECT COALESCE(SUM(balance_micro), 0) AS liability,
            COUNT(*) FILTER (WHERE balance_micro > 0) AS funded
     FROM wallet`
  );

  const dailyQ = pgPool.query<{ day: Date; added: string; spent: string; margin: string }>(
    `SELECT date_trunc('day', created_at) AS day,
       COALESCE( SUM(amount_micro) FILTER (WHERE amount_micro > 0 AND source IN ('stripe','paypal')), 0) AS added,
       COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
       COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0)
         - COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE kind = 'debit' AND meta ? 'baseCostMicro'), 0) AS margin
     FROM wallet_ledger ${winOnly}
     GROUP BY 1 ORDER BY 1`,
    args
  );

  // Breakdowns: group inference debits by a meta key. revenue = charged amount,
  // cost = recorded base cost, margin = revenue − cost.
  const breakdown = (metaKey: string) =>
    pgPool.query<{ key: string; revenue: string; cost: string; turns: string }>(
      `SELECT meta->>'${metaKey}' AS key,
         COALESCE(-SUM(amount_micro), 0) AS revenue,
         COALESCE( SUM((meta->>'baseCostMicro')::bigint) FILTER (WHERE meta ? 'baseCostMicro'), 0) AS cost,
         COUNT(*) AS turns
       FROM wallet_ledger
       WHERE kind = 'debit' AND meta ? '${metaKey}' ${win}
       GROUP BY 1 ORDER BY revenue DESC LIMIT 20`,
      args
    );

  const [totals, liability, daily, models, characters] = await Promise.all([
    totalsQ,
    liabilityQ,
    dailyQ,
    breakdown("model"),
    breakdown("characterId"),
  ]);

  const t = totals.rows[0];
  const providerCostMicro = Number(t?.provider_cost ?? 0);
  const revenueWithBase = Number(t?.revenue_with_base ?? 0);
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
    topupsMicro: Number(t?.topups ?? 0),
    compedMicro: Number(t?.comped ?? 0),
    spentMicro: Number(t?.spent ?? 0),
    providerCostMicro,
    marginMicro: revenueWithBase - providerCostMicro,
    refundedMicro: Number(t?.refunded ?? 0),
    liabilityMicro: Number(liability.rows[0]?.liability ?? 0),
    fundedWallets: Number(liability.rows[0]?.funded ?? 0),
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
  return withWalletLock(userId, async (client, balanceMicro) => {
    // Lazy crash-recovery: expire holds older than the TTL so a process that
    // died mid-turn doesn't lock funds forever. Runs under the wallet lock.
    await client.query(
      `UPDATE wallet_reserve SET status = 'expired'
         WHERE user_id = $1 AND status = 'held'
           AND created_at < now() - interval '${RESERVE_TTL}'`,
      [userId]
    );
    if (args.unpriced) {
      return {
        ok: false as const,
        reason: "unpriced_model" as const,
        requiredMicro: maxCostMicro,
        availableMicro: 0,
      };
    }
    const held = await client.query<{ held: string }>(
      `SELECT COALESCE(SUM(amount_micro), 0) AS held
         FROM wallet_reserve WHERE user_id = $1 AND status = 'held'`,
      [userId]
    );
    const heldMicro = Number(held.rows[0]?.held ?? 0);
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
    await client.query(
      `INSERT INTO wallet_reserve (id, user_id, amount_micro, model, chat_id, status)
       VALUES ($1,$2,$3,$4,$5,'held')`,
      [reserveId, userId, maxCostMicro, model, chatId]
    );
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
  return withWalletLock(userId, async (client, balanceMicro) => {
    const upd = await client.query(
      `UPDATE wallet_reserve SET status = 'settled', settled_at = now()
         WHERE id = $1 AND user_id = $2 AND status IN ('held', 'expired')`,
      [reserveId, userId]
    );
    if (upd.rowCount === 0) {
      // Reserve already settled or intentionally released → no debit.
      return { debited: false };
    }
    const cost = Math.max(0, Math.round(actualCostMicro));
    if (cost === 0) return { debited: false };
    const { applied } = await applyLedger(client, userId, balanceMicro, "debit", -cost, {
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
  await ensureBillingTables();
  await pgPool.query(
    `UPDATE wallet_reserve
        SET actual_cost_micro = $3, settle_meta = $4
      WHERE id = $1 AND user_id = $2 AND status IN ('held', 'expired') AND settled_at IS NULL`,
    [reserveId, userId, cost, meta ? JSON.stringify(meta) : null]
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
  await ensureBillingTables();
  const grace = Math.max(1, opts.graceMinutes ?? 15);
  const abandon = Math.max(grace, opts.abandonMinutes ?? 60);
  const limit = Math.min(1000, Math.max(1, opts.limit ?? 500));
  const { rows } = await pgPool.query<{
    id: string;
    user_id: string;
    actual_cost_micro: string | null;
    settle_meta: Record<string, unknown> | null;
    abandonable: boolean;
  }>(
    `SELECT id, user_id, actual_cost_micro, settle_meta,
            (created_at < now() - make_interval(mins => $3)) AS abandonable
       FROM wallet_reserve
      WHERE status IN ('held', 'expired') AND settled_at IS NULL
        AND created_at < now() - make_interval(mins => $2)
      ORDER BY created_at ASC
      LIMIT $1`,
    [limit, grace, abandon]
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
      const res = await pgPool.query(
        `UPDATE wallet_reserve SET status = 'released', settled_at = now()
          WHERE id = $1 AND status IN ('held', 'expired') AND actual_cost_micro IS NULL`,
        [r.id]
      );
      if (res.rowCount && res.rowCount > 0) {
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
  return withWalletLock(userId, async (client, balanceMicro) => {
    if (cost === 0) return { applied: false, balanceMicro };
    const { applied, newBalance } = await applyLedger(
      client,
      userId,
      balanceMicro,
      "debit",
      -cost,
      { source, refId, meta }
    );
    return { applied, balanceMicro: newBalance };
  });
}

/** Release a hold without debiting — for a managed turn that errored before it
 * produced (or billed) any output. Idempotent. */
export async function releaseReserve(userId: string, reserveId: string): Promise<void> {
  await withWalletLock(userId, async (client) => {
    await client.query(
      `UPDATE wallet_reserve SET status = 'released', settled_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'held'`,
      [reserveId, userId]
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
  const { userId, source, refId, kind = "credit", meta = null } = args;
  const amount = Math.max(0, Math.round(args.amountMicro));
  return withWalletLock(userId, async (client, balanceMicro) => {
    const { applied, newBalance } = await applyLedger(
      client,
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
  return withWalletLock(userId, async (client, balanceMicro) => {
    const { applied, newBalance } = await applyLedger(
      client,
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
  return withWalletLock(userId, async (client, balanceMicro) => {
    const prior = await client.query<{ clawed: string }>(
      `SELECT COALESCE(-SUM(amount_micro), 0) AS clawed
         FROM wallet_ledger
        WHERE user_id = $1
          AND kind IN ('refund', 'chargeback')
          AND meta->>'chargeId' = $2`,
      [userId, chargeId]
    );
    const priorMicro = Number(prior.rows[0]?.clawed ?? 0);
    const deltaMicro = cumulative - priorMicro;
    if (deltaMicro <= 0) return { applied: false, clawedMicro: 0, balanceMicro };
    const { applied, newBalance } = await applyLedger(
      client,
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
  await ensureBillingTables();
  const { rows } = await pgPool.query<{ cached: string | null; summed: string | null }>(
    `SELECT w.balance_micro AS cached,
            (SELECT COALESCE(SUM(amount_micro),0) FROM wallet_ledger l WHERE l.user_id = w.user_id) AS summed
       FROM wallet w WHERE w.user_id = $1`,
    [userId]
  );
  const cached = Number(rows[0]?.cached ?? 0);
  const summed = Number(rows[0]?.summed ?? 0);
  return { ok: cached === summed, cached, summed };
}
