// Per-USER spend reads for the billing dashboard — the user-facing sibling of
// wallet-analytics.ts (whose aggregates are platform-wide and carry margin/COGS
// legs). Everything here is scoped by userId and returns ONLY what the user was
// charged or credited: no revenueMicroSql/costMicroSql/marginMicroSql — COGS
// must never reach a user payload.
//
// Category dimension: the typed `spend_category` column, stamped on every
// debit at the write chokepoint (wallet.ts applyLedger → debitCategory). The
// queries here never parse jsonb. Debits predating the column have NULL
// category and are excluded from the categorized views (accepted data loss,
// no backfill — decision 2026-08-25); the daily "spent" series still sums ALL
// debits so it reconciles with the balance.

import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
// Relative-alias import matching wallet-analytics.ts (script-loader friendly).
import { db } from "@/db/index";
import { reqNum } from "@/db/coerce";
import { paymentTopup, walletLedger } from "@/db/schema/billing";
import { topupsMicroSql } from "@/lib/billing/margin-sql";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { SPEND_CATEGORIES, type SpendCategory } from "@/lib/billing/spend-categories";
import type { LedgerEntry } from "@/lib/billing/wallet";
import type { NowpaymentsStatus } from "@/lib/billing/nowpayments-ipn";
import { displayNowMs } from "@/lib/now";
// Type-only: the wire mappers below are pinned to the shared response schemas.
import type { PaymentsResponse, SpendSummaryResponse } from "@/lib/validators";

export interface SpendSummary {
  sinceDays: number;
  /** Ascending days, µUSD; days with no rows are absent (the chart fills). */
  daily: Array<{ day: string; spentMicro: number; addedMicro: number }>;
  categories: Array<{ category: SpendCategory; spentMicro: number; events: number }>;
  /** The day×category matrix behind the usage-history drill-down. */
  cells: Array<{ day: string; category: SpendCategory; spentMicro: number; events: number }>;
}

function dayKey(d: Date | string): string {
  const iso = d instanceof Date ? d.toISOString() : String(d);
  return iso.slice(0, 10);
}

export async function getSpendSummary(userId: string, sinceDays = 30): Promise<SpendSummary> {
  // A display window (every caller renders it), so the DISPLAY clock — bound,
  // not SQL now(), so a pinned CHAR_FAKE_NOW reaches it (lib/now.ts).
  const now = new Date(displayNowMs()).toISOString();
  const win = sql` AND created_at >= ${now}::timestamptz - make_interval(days => ${sinceDays})`;
  const dailyQ = db.execute<{ day: Date | string; spent: string; added: string }>(
    sql`SELECT date_trunc('day', created_at) AS day,
          COALESCE(-SUM(amount_micro) FILTER (WHERE kind = 'debit'), 0) AS spent,
          ${sql.raw(topupsMicroSql())} AS added
        FROM wallet_ledger
        WHERE user_id = ${userId}${win}
        GROUP BY 1 ORDER BY 1`
  );
  const categoriesQ = db.execute<{ category: string; spent: string; events: string }>(
    sql`SELECT spend_category AS category,
          COALESCE(-SUM(amount_micro), 0) AS spent,
          COUNT(*) AS events
        FROM wallet_ledger
        WHERE user_id = ${userId} AND kind = 'debit' AND spend_category IS NOT NULL${win}
        GROUP BY 1 ORDER BY spent DESC`
  );
  const cellsQ = db.execute<{ day: Date | string; category: string; spent: string; events: string }>(
    sql`SELECT date_trunc('day', created_at) AS day,
          spend_category AS category,
          COALESCE(-SUM(amount_micro), 0) AS spent,
          COUNT(*) AS events
        FROM wallet_ledger
        WHERE user_id = ${userId} AND kind = 'debit' AND spend_category IS NOT NULL${win}
        GROUP BY 1, 2 ORDER BY 1 DESC`
  );
  const [daily, categories, cells] = await Promise.all([dailyQ, categoriesQ, cellsQ]);
  // The CHECK constraint guarantees only SPEND_CATEGORIES values exist; the
  // filter below is type narrowing, not a data expectation.
  const known = new Set<string>(SPEND_CATEGORIES);
  return {
    sinceDays,
    daily: daily.rows.map((r) => ({
      day: dayKey(r.day),
      spentMicro: reqNum(r.spent, "spent"),
      addedMicro: reqNum(r.added, "added"),
    })),
    categories: categories.rows
      .filter((r) => known.has(r.category))
      .map((r) => ({
        category: r.category as SpendCategory,
        spentMicro: reqNum(r.spent, "spent"),
        events: reqNum(r.events, "events"),
      })),
    cells: cells.rows
      .filter((r) => known.has(r.category))
      .map((r) => ({
        day: dayKey(r.day),
        category: r.category as SpendCategory,
        spentMicro: reqNum(r.spent, "spent"),
        events: reqNum(r.events, "events"),
      })),
  };
}

/** The USD-at-the-edge wire form of a ledger entry — ONE mapping for every
 *  route that serves ledger rows (ledger, payments, spend/events), matching
 *  LedgerEntrySchema in validators.ts. */
export function ledgerEntryToWire(r: LedgerEntry): {
  id: string;
  kind: string;
  amountUsd: number;
  balanceAfterUsd: number;
  source: string | null;
  createdAt: string;
  meta: Record<string, unknown> | null;
} {
  return {
    id: r.id,
    kind: r.kind,
    amountUsd: r.amountMicro / MICRO_PER_USD,
    balanceAfterUsd: r.balanceAfterMicro / MICRO_PER_USD,
    source: r.source,
    createdAt: r.createdAt,
    meta: r.meta,
  };
}

/** The Stripe ref a topup credit's meta names (sessionId for hosted Checkout,
 *  paymentIntentId for the in-sheet intent) — the key of its payment_topup row. */
function topupRef(meta: Record<string, unknown> | null): string | null {
  const m = meta ?? {};
  if (m.kind !== "topup") return null;
  const ref = m.sessionId ?? m.paymentIntentId;
  return typeof ref === "string" && ref ? ref : null;
}

/** Receipt join: entryId → receipt_url for the ledger rows whose topup has a
 *  captured receipt. ONE implementation of the lookup — getPaymentsHistory and
 *  the admin billing route both go through it, so the two surfaces can't
 *  resolve receipts differently. User-scoped like everything here. */
export async function receiptUrlsFor(
  userId: string,
  entries: Array<Pick<LedgerEntry, "id" | "meta">>
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const refs = entries
    .map((e) => topupRef(e.meta))
    .filter((ref): ref is string => ref !== null);
  if (refs.length === 0) return out;
  const topups = await db
    .select({ providerRef: paymentTopup.providerRef, receiptUrl: paymentTopup.receiptUrl })
    .from(paymentTopup)
    .where(and(eq(paymentTopup.userId, userId), inArray(paymentTopup.providerRef, refs)));
  const byRef = new Map<string, string>();
  for (const t of topups) if (t.receiptUrl) byRef.set(t.providerRef, t.receiptUrl);
  for (const e of entries) {
    const ref = topupRef(e.meta);
    const url = ref ? byRef.get(ref) : undefined;
    if (url) out.set(e.id, url);
  }
  return out;
}

const toEntry = (r: typeof walletLedger.$inferSelect): LedgerEntry => ({
  id: r.id,
  userId: r.userId,
  kind: r.kind,
  amountMicro: r.amountMicro,
  balanceAfterMicro: r.balanceAfterMicro,
  source: r.source,
  refId: r.refId,
  meta: r.meta,
  createdAt: r.createdAt,
});

/** Debits of one category on one day (drill-down under the day×category grid).
 *  `day` is a validated YYYY-MM-DD (route regex); user_id + the day window ride
 *  the (user_id, created_at DESC) index, the spend_category column filters the
 *  residue. */
export async function getSpendEvents(
  userId: string,
  args: { day: string; category: SpendCategory; limit?: number; offset?: number }
): Promise<{ entries: LedgerEntry[]; total: number }> {
  const limit = Math.min(200, Math.max(1, args.limit ?? 50));
  const offset = Math.max(0, args.offset ?? 0);
  const where = and(
    eq(walletLedger.userId, userId),
    eq(walletLedger.kind, "debit"),
    sql`created_at >= ${args.day}::date AND created_at < ${args.day}::date + interval '1 day'`,
    eq(walletLedger.spendCategory, args.category)
  );
  const rowsQ = db
    .select()
    .from(walletLedger)
    .where(where)
    .orderBy(desc(walletLedger.createdAt), desc(walletLedger.id))
    .limit(limit)
    .offset(offset);
  const countQ = db.select({ count: sql<string>`COUNT(*)` }).from(walletLedger).where(where);
  const [rows, counts] = await Promise.all([rowsQ, countQ]);
  return { entries: rows.map(toEntry), total: reqNum(counts[0]?.count, "count") };
}

export type TopupAttemptStatus = "pending" | "failed" | "expired";

export interface PaymentsHistory {
  /** Money-movement ledger rows (everything but debits), newest first.
   *  `receiptUrl` joins the topup row via the credit meta's Stripe ref —
   *  null for NOWPayments, non-topup rows, and pre-capture history. */
  entries: Array<LedgerEntry & { receiptUrl: string | null }>;
  total: number;
  /** Recent unfinished/failed top-up attempts — a strip, not part of the
   *  paginated record (succeeded attempts ARE the ledger credits above). */
  attempts: Array<{
    id: string;
    provider: string;
    amountMicro: number;
    status: TopupAttemptStatus;
    createdAt: string;
  }>;
}

const ATTEMPT_WINDOW_DAYS = 30;
const ATTEMPT_LIMIT = 10;

/** payment_topup statuses that mean "this payment reached its end state with
 *  money settled (or settled-then-returned)" — NOT an unfinished attempt.
 *  Stripe rows settle as 'succeeded' (stripe.ts); NOWPayments rows keep the
 *  provider's own vocabulary and settle as 'finished' ('refunded' is settled-
 *  then-returned, also terminal — nowpayments-ipn.ts TERMINAL_STATUSES). Typed
 *  against the NOWPayments union so a provider-vocabulary typo is a compile
 *  error, not a crypto top-up stuck in "Recent attempts" as pending forever. */
const SETTLED_TOPUP_STATUSES = ["succeeded", "finished", "refunded"] satisfies Array<
  NowpaymentsStatus | "succeeded"
>;

export async function getPaymentsHistory(
  userId: string,
  opts: { limit?: number; offset?: number } = {}
): Promise<PaymentsHistory> {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const where = and(eq(walletLedger.userId, userId), sql`kind <> 'debit'`);
  const rowsQ = db
    .select()
    .from(walletLedger)
    .where(where)
    .orderBy(desc(walletLedger.createdAt), desc(walletLedger.id))
    .limit(limit)
    .offset(offset);
  const countQ = db.select({ count: sql<string>`COUNT(*)` }).from(walletLedger).where(where);
  // Anything not settled reads as an attempt: 'failed'/'expired' verbatim,
  // everything else — 'created', and NOWPayments' in-flight vocabulary
  // (waiting/confirming/confirmed/sending/partially_paid) — as "pending".
  const attemptsQ = db
    .select()
    .from(paymentTopup)
    .where(
      and(
        eq(paymentTopup.userId, userId),
        notInArray(paymentTopup.status, SETTLED_TOPUP_STATUSES),
        sql`created_at >= ${new Date(displayNowMs()).toISOString()}::timestamptz - make_interval(days => ${ATTEMPT_WINDOW_DAYS})`
      )
    )
    .orderBy(desc(paymentTopup.createdAt))
    .limit(ATTEMPT_LIMIT);
  const [rows, counts, attempts] = await Promise.all([rowsQ, countQ, attemptsQ]);
  const receipts = await receiptUrlsFor(userId, rows);
  return {
    entries: rows.map((r) => ({ ...toEntry(r), receiptUrl: receipts.get(r.id) ?? null })),
    total: reqNum(counts[0]?.count, "count"),
    attempts: attempts.map((a) => ({
      id: a.id,
      provider: a.provider,
      amountMicro: a.amountMicro,
      status:
        a.status === "failed" ? "failed" : a.status === "expired" ? "expired" : "pending",
      createdAt: a.createdAt,
    })),
  };
}

// ── wire mappings (µUSD→USD at the edge) ────────────────────────────────────
// ONE mapper per response schema, shared by each user route and its admin twin
// (/api/billing/spend ↔ /api/admin/users/[id]/spend, same for payments) so the
// two surfaces can never drift apart in shape or conversion.

export function spendSummaryToWire(s: SpendSummary): SpendSummaryResponse {
  return {
    sinceDays: s.sinceDays,
    daily: s.daily.map((d) => ({
      day: d.day,
      spentUsd: d.spentMicro / MICRO_PER_USD,
      addedUsd: d.addedMicro / MICRO_PER_USD,
    })),
    categories: s.categories.map((c) => ({
      category: c.category,
      spentUsd: c.spentMicro / MICRO_PER_USD,
      events: c.events,
    })),
    cells: s.cells.map((c) => ({
      day: c.day,
      category: c.category,
      spentUsd: c.spentMicro / MICRO_PER_USD,
      events: c.events,
    })),
  };
}

export function paymentsHistoryToWire(h: PaymentsHistory): PaymentsResponse {
  return {
    entries: h.entries.map((e) => ({ ...ledgerEntryToWire(e), receiptUrl: e.receiptUrl })),
    total: h.total,
    attempts: h.attempts.map((a) => ({
      id: a.id,
      provider: a.provider,
      amountUsd: a.amountMicro / MICRO_PER_USD,
      status: a.status,
      createdAt: a.createdAt,
    })),
  };
}
