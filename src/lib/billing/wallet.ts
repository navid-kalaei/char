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
// Also loaded outside Next by scripts/ts-register.mjs (the `@/` alias resolves
// there) and by the visual flows through require() — see visual-flow.ts.
import {
  db,
  wallet as walletTable,
  walletLedger,
  walletReserve,
  clawbackReview,
} from "@/db/index";
import { reqNum } from "@/db/coerce";
import { parseOrThrow } from "@/lib/validation";
// Reserve/reconcile timing invariant lives in one pure module (audit #9a): the
// TTL string, the grace/abandon defaults, and the ordering clamp all derive from
// shared minute constants there, so `RESERVE_TTL < grace <= abandon` can't drift.
import { RESERVE_TTL_INTERVAL, resolveReconcileWindow } from "@/lib/billing/timing";
import { debitCategory } from "@/lib/billing/spend-categories";
// The ONE meta key margin analytics filter on (margin-sql.ts) — the negative-
// margin guard below must read the same key or it guards a different figure.
// PROMO_SOURCE: the ledger source for all promo money movement; promo grants
// carry per-grant expiry accounting (promo_redemption.remaining_micro) that
// applyLedger maintains on every spend — see consumePromoRemaining below.
import {
  BASE_COST_ESTIMATED_KEY,
  BASE_COST_KEY,
  PROMO_FUNDED_KEY,
  PROMO_SOURCE,
} from "@/lib/billing/margin-sql";
import type { PaymentProviderId } from "@/lib/billing/payment-providers";
import { assertNever } from "@/lib/utils";

// Drizzle transaction handle — the query-builder surface scoped to the open
// transaction. Derived from db.transaction's callback so we don't depend on
// drizzle-orm's internal generic types.
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Ledger metadata is free-form per entry type (Stripe ids, model, admin note);
// the backstop only enforces it's a JSON object, preserving all keys.
const LedgerMetaSchema = z.record(z.string(), z.unknown());

// RESERVE_TTL (how long a held reserve may live before the lazy sweep expires
// it) is derived in ./timing as RESERVE_TTL_INTERVAL — see the ordering invariant
// there. Consumed below as `${RESERVE_TTL_INTERVAL}::interval`.

/** The kinds a `wallet_ledger` row can take — derived from the column itself
 * (db/schema/billing.ts owns the ONE list, which also feeds the DB CHECK). */
export type LedgerKind = (typeof walletLedger.$inferSelect)["kind"];

/** Named handles for the same values, for JS expression sites (e.g.
 * `applyLedger(..., LEDGER_KIND.DEBIT, ...)`). `satisfies` pins every value to
 * the derived union, so dropping a kind from the schema breaks this at compile
 * time. Note: raw-SQL `FILTER (WHERE kind = 'debit')` predicates keep the
 * literal in the SQL text — a const can't substitute into a query string, and
 * the column is already type-checked at every write through this union. */
const LEDGER_KIND = {
  CREDIT: "credit",
  DEBIT: "debit",
  REFUND: "refund",
  CHARGEBACK: "chargeback",
  ADJUSTMENT: "adjustment",
} as const satisfies Record<string, LedgerKind>;

/**
 * What a debit says about its provider COGS — a REQUIRED argument at every debit
 * entry point (`settleTurn` / `debit` / `recordSettleInputs`). `baseCostMicro`
 * used to be a convention that three hand-written comments begged future
 * producers to honour; a producer that forgot it type-checked, inserted cleanly,
 * and vanished from BOTH legs of every margin guard at once (margin-sql.ts's
 * priced-debit subset). The union makes SILENCE impossible instead: you must say
 * measured, estimated, or none-with-a-reason, and `tsc` fails if you say
 * nothing. Plan: docs/archive/margin/margin-integrity-plan.md §4 P3.
 *
 * The STORED wire shape is deliberately unchanged — `cogsMeta` below merges a
 * priced variant into the same `baseCostMicro` + `baseCostEstimated` keys every
 * SQL aggregate and every historical row already depends on.
 */
export type DebitCogs =
  /** Provider-reported or operator-declared — a real figure. */
  | { kind: "measured"; baseCostMicro: number }
  /** The substring price-table's guess (usage-pricing `priceKnown: false`). */
  | { kind: "estimated"; baseCostMicro: number }
  /** Deliberately cost-free / cost-unknown, justified in one line at the call
   *  site. Stays OUT of the priced subset — that is the point, and it is now a
   *  stated choice on the row (`cogsNone`) rather than an absence. */
  | { kind: "none"; reason: string };

/** The meta key recording WHY a debit carries no COGS. Never read by the money
 * aggregates (a "none" row is outside the priced subset by construction) — it
 * exists so the omission is auditable in the row itself. */
const COGS_NONE_KEY = "cogsNone";

/** The two-field result of `quoteBaseCostMicro` (and the same costMicro/known
 * pair creator rows carry) as the union — the ONE place that decision is made,
 * so "priceKnown false ⇒ estimated" can't be spelled differently per producer. */
export function cogsFromQuote(baseCostMicro: number, priceKnown: boolean): DebitCogs {
  return priceKnown ? { kind: "measured", baseCostMicro } : { kind: "estimated", baseCostMicro };
}

/** Merge a producer's `meta` with its COGS declaration into the stored row
 * shape. The ONLY writer of `baseCostMicro` / `baseCostEstimated` in the app. */
function cogsMeta(
  meta: Record<string, unknown> | null | undefined,
  cogs: DebitCogs
): Record<string, unknown> {
  const base = { ...(meta ?? {}) };
  switch (cogs.kind) {
    case "measured":
      return { ...base, [BASE_COST_KEY]: cogs.baseCostMicro, [BASE_COST_ESTIMATED_KEY]: false };
    case "estimated":
      return { ...base, [BASE_COST_KEY]: cogs.baseCostMicro, [BASE_COST_ESTIMATED_KEY]: true };
    case "none":
      // The runtime half of the guarantee: the analytics predicate keys on the
      // PRESENCE of baseCostMicro, so a "none" row that smuggled the key in via
      // meta would be counted as priced with no cost — revenue with a free
      // COGS leg, i.e. margin overstated. Loud, not silent.
      if (BASE_COST_KEY in base)
        throw new Error(
          `wallet: DebitCogs "none" (${cogs.reason}) carries ${BASE_COST_KEY} in meta — declare it measured/estimated instead`
        );
      return { ...base, [COGS_NONE_KEY]: cogs.reason };
    default:
      return assertNever(cogs);
  }
}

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

/** Expiring-grant accounting: spend consumes promo credit FIRST, soonest-expiry
 * first (NULL expiry = never = last), by decrementing promo_redemption.
 * remaining_micro inside the SAME locked transaction as the debit — the wallet
 * row lock already serializes all of a user's money writes, so no extra locking.
 * The expiry sweep then claws back only what remains. Runs on plain debits only:
 * promo-source rows (expiry/clawback) carry their own grant accounting, and
 * refunds/chargebacks reverse PURCHASED money, never promo.
 * Cost: one indexed SELECT per debit over a user's handful of grant rows.
 *
 * Returns the µUSD actually taken from promo grants — the funding split the
 * ledger row records (see the stamp in applyLedger, plan R1). */
async function consumePromoRemaining(tx: Tx, userId: string, spentMicro: number): Promise<number> {
  if (spentMicro <= 0) return 0;
  const { rows } = await tx.execute<{ id: string; remaining_micro: string }>(
    sql`SELECT id, remaining_micro FROM promo_redemption
         WHERE user_id = ${userId} AND remaining_micro > 0
           AND (expires_at IS NULL OR expires_at > now())
         ORDER BY expires_at ASC NULLS LAST, created_at ASC
         FOR UPDATE`
  );
  let left = spentMicro;
  for (const row of rows) {
    if (left <= 0) break;
    const take = Math.min(Number(row.remaining_micro), left);
    await tx.execute(
      sql`UPDATE promo_redemption SET remaining_micro = remaining_micro - ${take} WHERE id = ${row.id}`
    );
    left -= take;
  }
  return spentMicro - left;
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
  opts: {
    source?: string | null;
    refId?: string | null;
    meta?: Record<string, unknown> | null;
    /** false = a PAID-ONLY debit (withPaidOnlyDebit): it must not draw down
     *  promo grants, or the promo it was refused from would be spent anyway. */
    consumePromo?: boolean;
  }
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
      // Typed spend attribution, stamped HERE (the one insert every debit
      // passes through — settle, plain debit, reconcile) from the ONE
      // classifier in spend-categories.ts. Dashboard rollups GROUP BY this
      // column; queries never parse meta. CHECK-constrained to the closed set.
      spendCategory:
        kind === LEDGER_KIND.DEBIT
          ? debitCategory({ source: opts.source ?? null, meta: opts.meta ?? null })
          : null,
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
  // Promo-first spend accounting (same tx — atomic with the debit). The
  // ORDERING is load-bearing and must not be "tidied": the insert runs FIRST
  // and this only runs when it actually applied, which is what makes promo
  // consumption idempotent — a replayed (source, refId) debit returns above and
  // never re-consumes a grant. So the funding split is stamped onto the row
  // just inserted, by id, in this same transaction — never computed up front
  // and passed in via opts.meta (that would double-consume on every replay).
  if (kind === LEDGER_KIND.DEBIT && opts.source !== PROMO_SOURCE && opts.consumePromo !== false) {
    const promoFundedMicro = await consumePromoRemaining(tx, userId, -amountMicro);
    const rowId = inserted[0]?.id;
    // ponytail: skipped when 0 — absent and 0 read identically (COALESCE), and
    // the common all-cash debit stays one write.
    if (promoFundedMicro > 0 && rowId) {
      await tx.execute(
        sql`UPDATE wallet_ledger
               SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object(${PROMO_FUNDED_KEY}::text, ${promoFundedMicro}::bigint)
             WHERE id = ${rowId}`
      );
    }
  }
  // Money-anomaly alert: a balance-reducing event that left the wallet in the RED
  // (crossed into negative, or pushed an already-negative wallet deeper). The
  // payload carries the CAUSE (kind/source/refId/amount) so the alert IS the
  // trace — chargeback/refund clawbacks on already-spent credit, an over-cost
  // settle, or a negative admin adjust. Lazy import keeps Sentry out of the
  // type-stripped test runner; never throws (alerting must not break billing).
  if (newBalance < 0 && amountMicro < 0) {
    void import("@/lib/report-error")
      .then((m) =>
        m.alertPaymentAnomaly("wallet-went-negative", {
          userId,
          kind,
          source: opts.source ?? null,
          refId: opts.refId ?? null,
          amountMicro,
          previousBalanceMicro: currentBalance,
          newBalanceMicro: newBalance,
          crossedZero: currentBalance >= 0,
        })
      )
      .catch(() => {});
  }
  // Money-anomaly alert: a debit whose recorded provider COGS EXCEEDS what the
  // user was charged — char paid upstream more than it billed (audit F2). The
  // charge itself stays exact (the user received the service); this only makes
  // the bleed loud on the FIRST occurrence instead of waiting for someone to
  // open the margin dashboard. baseCostEstimated distinguishes a substring-table
  // guess from a real (provider-reported / operator-declared) negative margin.
  // Same lazy-import, never-throws discipline as wallet-went-negative above.
  const baseCostMicro = opts.meta?.[BASE_COST_KEY];
  if (kind === LEDGER_KIND.DEBIT && typeof baseCostMicro === "number" && baseCostMicro > -amountMicro) {
    const chargedMicro = -amountMicro;
    void import("@/lib/report-error")
      .then((m) =>
        m.alertPaymentAnomaly("negative-margin", {
          userId,
          // The alert throttle keys THIS scope on the model (report-error.ts):
          // without it every underwater turn is a distinct refId and the flood
          // the throttle exists to stop passes straight through. `model` is the
          // branded catalog id everywhere except images, which write `modelId`.
          model:
            typeof opts.meta?.model === "string"
              ? opts.meta.model
              : typeof opts.meta?.modelId === "string"
                ? opts.meta.modelId
                : null,
          source: opts.source ?? null,
          refId: opts.refId ?? null,
          chargedMicro,
          baseCostMicro,
          baseCostEstimated:
            typeof opts.meta?.[BASE_COST_ESTIMATED_KEY] === "boolean"
              ? opts.meta[BASE_COST_ESTIMATED_KEY]
              : null,
          marginMicro: chargedMicro - baseCostMicro,
        })
      )
      .catch(() => {});
  }
  return { applied: true, newBalance };
}

// --- reads ------------------------------------------------------------------
//
// Read-only billing ANALYTICS (risk surface, platform stats, per-user
// leaderboard) live in wallet-analytics.ts. The reads below are the per-user
// views tied to the wallet primitives (balance/ledger/lifetime totals).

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

// --- paid-only balance (the Privacy Pass, private-encrypted-chats.md §11.1) --
//
// Some purchases may be paid ONLY from money the user put in — never promo or
// welcome credit (farming). Promo is spent first on every ordinary debit
// (consumePromoRemaining), so the `promo_redemption.remaining_micro` sum is
// exactly the promo-funded part of the balance — EXPIRED grants included: their
// money stays in balance_micro until the reconcile tick claws it, so excluding
// them would let expired promo pass for paid money in that window. Holds count
// against paid money too (conservative: a hold may later be settled from promo).

/** The ONE definition: balance − held reserves − promo remaining. */
export function paidAvailableFrom(balanceMicro: number, heldMicro: number, promoRemainingMicro: number): number {
  return balanceMicro - heldMicro - promoRemainingMicro;
}

type Queryable = Pick<Tx, "execute">;

async function heldAndPromoMicro(q: Queryable, userId: string): Promise<{ heldMicro: number; promoMicro: number }> {
  const { rows } = await q.execute<{ held: string; promo: string }>(
    sql`SELECT
          (SELECT COALESCE(SUM(amount_micro), 0) FROM wallet_reserve
            WHERE user_id = ${userId} AND status = 'held') AS held,
          (SELECT COALESCE(SUM(remaining_micro), 0) FROM promo_redemption
            WHERE user_id = ${userId} AND remaining_micro > 0) AS promo`
  );
  return { heldMicro: reqNum(rows[0]?.held ?? 0, "held"), promoMicro: reqNum(rows[0]?.promo ?? 0, "promo") };
}

async function paidParts(userId: string): Promise<{ balanceMicro: number; heldMicro: number; promoMicro: number }> {
  const walletRows = await db
    .select({ balanceMicro: walletTable.balanceMicro })
    .from(walletTable)
    .where(eq(walletTable.userId, userId));
  return { balanceMicro: Number(walletRows[0]?.balanceMicro ?? 0), ...(await heldAndPromoMicro(db, userId)) };
}

/** Paid-only available balance, unlocked (a view / a sweep pre-check). The
 *  debit re-reads it under the wallet lock. */
export async function getPaidAvailableMicro(userId: string): Promise<number> {
  const p = await paidParts(userId);
  return paidAvailableFrom(p.balanceMicro, p.heldMicro, p.promoMicro);
}

/** Paid money with holds NOT subtracted (balance − promo remaining): "did a
 *  clawback eat the paid money?" — a transient turn hold must not end a pass. */
export async function getPaidBalanceMicro(userId: string): Promise<number> {
  const p = await paidParts(userId);
  return paidAvailableFrom(p.balanceMicro, 0, p.promoMicro);
}

export type WalletTx = Tx;

export type PaidOnlyDebitResult = { ok: false; paidAvailableMicro: number } | { ok: true; applied: boolean };

export interface PaidOnlyDebitCtx {
  /** The locked transaction — the caller's own row writes ride it, so the
   *  debit and what it bought commit (or roll back) together. */
  tx: Tx;
  paidAvailableMicro: number;
  /** ONE debit from paid money only, idempotent on (source, refId). Writes
   *  NOTHING when paid-available does not cover `amountMicro`. */
  debitPaidOnly(args: {
    amountMicro: number;
    source: string;
    refId: string;
    cogs: DebitCogs;
    meta?: Record<string, unknown> | null;
  }): Promise<PaidOnlyDebitResult>;
}

/** Run `fn` under the wallet row lock with a paid-only debit available. The
 *  wallet stays the only ledger writer; `fn` writes its own rows on `ctx.tx`. */
export async function withPaidOnlyDebit<T>(userId: string, fn: (ctx: PaidOnlyDebitCtx) => Promise<T>): Promise<T> {
  return withWalletLock(userId, async (tx, balanceMicro) => {
    const { heldMicro, promoMicro } = await heldAndPromoMicro(tx, userId);
    const paidAvailableMicro = paidAvailableFrom(balanceMicro, heldMicro, promoMicro);
    let used = false;
    return fn({
      tx,
      paidAvailableMicro,
      async debitPaidOnly(args) {
        // One per lock: the paid figure above is stale after a debit.
        if (used) throw new Error("wallet: one paid-only debit per withPaidOnlyDebit");
        used = true;
        const amount = Math.max(0, Math.round(args.amountMicro));
        if (paidAvailableMicro < amount) return { ok: false, paidAvailableMicro };
        const { applied } = await applyLedger(tx, userId, balanceMicro, LEDGER_KIND.DEBIT, -amount, {
          source: args.source,
          refId: args.refId,
          meta: cogsMeta(args.meta, args.cogs),
          consumePromo: false,
        });
        return { ok: true, applied };
      },
    });
  });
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

/** Total ledger rows for one user — pagination metadata for getLedger pages. */
export async function getLedgerCount(userId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<string>`COUNT(*)` })
    .from(walletLedger)
    .where(eq(walletLedger.userId, userId));
  return Number(rows[0]?.count ?? 0);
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

// ── Chargeback review (write) ───────────────────────────────────────────────
// The read-only risk surface (getNegativeWallets / getClawbackEvents /
// getRiskCounts) lives in wallet-analytics.ts; this write stays here.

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
          lt(walletReserve.createdAt, sql`now() - ${RESERVE_TTL_INTERVAL}::interval`)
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
  /** REQUIRED — see DebitCogs. Merged into the stored meta below. */
  cogs: DebitCogs;
  meta?: Record<string, unknown> | null;
}): Promise<{ debited: boolean }> {
  return settleWithMeta(args.userId, args.reserveId, args.actualCostMicro, cogsMeta(args.meta, args.cogs));
}

/**
 * The settle body, taking meta that ALREADY carries its COGS keys. Exists for
 * the reconcile replay (below), which reads `settle_meta` back out of Postgres:
 * that value was produced by `cogsMeta` at `recordSettleInputs` time, so it is
 * already a typed declaration — re-deriving a `DebitCogs` from it would mean
 * re-parsing our own output and could only ever disagree with what the anchor
 * recorded. Replay is therefore exempt from the union BY CONSTRUCTION, not by
 * omission; the row's COGS was chosen at record time, in a compile-checked seam.
 */
async function settleWithMeta(
  userId: string,
  reserveId: string,
  actualCostMicro: number,
  meta: Record<string, unknown> | null
): Promise<{ debited: boolean }> {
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
      .returning({ id: walletReserve.id, reservedMicro: walletReserve.amountMicro });
    if (upd.length === 0) {
      // Reserve already settled or intentionally released → no debit.
      return { debited: false };
    }
    const cost = Math.max(0, Math.round(actualCostMicro));
    const reservedMicro = Number(upd[0]?.reservedMicro ?? 0);
    if (cost > reservedMicro) {
      // The settled charge exceeded the pre-flight reserve — the gate authorized
      // less than the final cost (e.g. a prompt-token estimate that under-counted
      // vs the provider's real count). Bounded per-turn and the resulting negative
      // balance then locks the gate, but never silent: flag it so the reserve pad
      // (chat-billing RESERVE_PROMPT_PAD) can be tuned. Log-only, lazy import so
      // the Sentry SDK never loads in the type-stripped test runner.
      void import("@/lib/report-error")
        .then((m) => m.alertPaymentAnomaly("settle-exceeds-reserve", { userId, reserveId, reservedMicro, settledMicro: cost }))
        .catch(() => {});
    }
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
  /** REQUIRED — see DebitCogs. The anchor stores the SAME merged meta the debit
   *  would, which is exactly why the replay path can trust it verbatim. */
  cogs: DebitCogs;
  meta?: Record<string, unknown> | null;
}): Promise<void> {
  const { userId, reserveId } = args;
  const meta = cogsMeta(args.meta, args.cogs);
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

const anchorCogsSchema = z.object({ [BASE_COST_KEY]: z.number(), [BASE_COST_ESTIMATED_KEY]: z.boolean() });

/** The summed COGS the reserve's settle anchor last recorded (`recordSettleInputs`
 * → `cogsMeta`), for a multi-pass job that must resume its running cost rather
 * than restart it at 0 (the creator build, audit F3). Null when no anchor was
 * written or it declared no COGS. */
export async function readSettleAnchorCogs(
  userId: string,
  reserveId: string
): Promise<{ baseCostMicro: number; known: boolean } | null> {
  const rows = await db
    .select({ meta: walletReserve.settleMeta })
    .from(walletReserve)
    .where(and(eq(walletReserve.id, reserveId), eq(walletReserve.userId, userId)))
    .limit(1);
  const parsed = anchorCogsSchema.safeParse(rows[0]?.meta);
  if (!parsed.success) return null;
  return { baseCostMicro: parsed.data[BASE_COST_KEY], known: !parsed.data[BASE_COST_ESTIMATED_KEY] };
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
 * in-flight stream is never reconciled out from under itself — enforced, not
 * assumed: resolveReconcileWindow (./timing, audit #9a) clamps grace above the
 * TTL even under an opts/env override. All time math is
 * DB-side (no app/DB clock-skew). Reads outside the per-user lock; settleTurn /
 * the abandon update re-check status atomically, so a turn that settles
 * concurrently just no-ops here.
 */
export async function reconcileUnsettledReserves(
  opts: { graceMinutes?: number; abandonMinutes?: number; limit?: number } = {}
): Promise<ReconcileResult> {
  // Defaults + the ordering clamp (RESERVE_TTL < grace <= abandon) are applied
  // centrally so no caller/env override can violate the invariant (audit #9a).
  const { graceMin: grace, abandonMin: abandon } = resolveReconcileWindow(opts);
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
      // REPLAY, not a new decision: `settle_meta` was written by cogsMeta at
      // recordSettleInputs time, so its COGS keys are already a typed
      // declaration. Passed through verbatim via settleWithMeta — see the note
      // there for why this path is exempt from DebitCogs by construction.
      const { debited } = await settleWithMeta(r.user_id, r.id, cost, r.settle_meta);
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
  /** REQUIRED — see DebitCogs. */
  cogs: DebitCogs;
  meta?: Record<string, unknown> | null;
}): Promise<{ applied: boolean; balanceMicro: number }> {
  const { userId, source, refId } = args;
  const meta = cogsMeta(args.meta, args.cogs);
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
 * produced (or billed) any output. Idempotent. Matches `expired` as well as
 * `held` (audit S8): a durable image task that fails after the 10-min TTL has
 * lazily flipped the row to `expired`, and a release that skipped it would leave
 * the hold open (and still settle-able) until the 60-min abandon. */
export async function releaseReserve(userId: string, reserveId: string): Promise<void> {
  await withWalletLock(userId, async (tx) => {
    await tx
      .update(walletReserve)
      .set({ status: "released", settledAt: sql`now()` })
      .where(
        and(
          eq(walletReserve.id, reserveId),
          eq(walletReserve.userId, userId),
          inArray(walletReserve.status, ["held", "expired"])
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
  source: string; // a PaymentProviderId (billing/payment-providers.ts), 'admin', or PROMO_SOURCE
  refId: string; // event id / topup id / admin action id / promo_redemption id — required for idempotency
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
 * The already-clawed sum is scoped per (source, chargeId): charge-id namespaces
 * are per-provider, so two rails using the same id string never share a budget.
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
          eq(walletLedger.source, source),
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

/** Ledger refId prefixes of the two promo-grant reversals; the grant id
 * follows. ONE spelling — the claw-back, the expiry and the refund-exposure
 * reader below all key on them. */
export const PROMO_EXPIRE_REF_PREFIX = "expire:";
export const PROMO_CLAWBACK_REF_PREFIX = "clawback:";

/** µUSD the expiry sweep already clawed from grant `r` (0 when it never
 * expired). Expiry is capped at the balance, so this can be below the
 * remainder it zeroed. */
const expiredClawedMicro = sql`COALESCE((
  SELECT -e.amount_micro FROM wallet_ledger e
   WHERE e.source = ${PROMO_SOURCE}
     AND e.ref_id = ${PROMO_EXPIRE_REF_PREFIX} || r.id::text), 0)`;

/**
 * Expire one promo grant: zero its remaining_micro and claw back that remainder,
 * capped at the CURRENT balance so expiry never *creates* a negative wallet
 * (a chargeback may already have eaten the credit — then the remainder is
 * zeroed with a smaller/no debit). Zeroing + ledger write share one locked
 * transaction, so a concurrent spend can't consume what expiry is clawing.
 * Idempotent twice over: the `remaining_micro > 0 AND expired` guard makes a
 * replay a no-op, and the ledger refId `expire:<redemptionId>` backstops it.
 */
export async function expirePromoGrant(args: {
  userId: string;
  redemptionId: string;
}): Promise<{ applied: boolean; clawedMicro: number }> {
  const { userId, redemptionId } = args;
  return withWalletLock(userId, async (tx, balanceMicro) => {
    const { rows } = await tx.execute<{ remaining_micro: string }>(
      sql`SELECT remaining_micro FROM promo_redemption
           WHERE id = ${redemptionId}::uuid AND user_id = ${userId}
             AND remaining_micro > 0
             AND expires_at IS NOT NULL AND expires_at <= now()
           FOR UPDATE`
    );
    const first = rows[0];
    if (!first) return { applied: false, clawedMicro: 0 };
    const remaining = Number(first.remaining_micro);
    await tx.execute(
      sql`UPDATE promo_redemption SET remaining_micro = 0 WHERE id = ${redemptionId}::uuid`
    );
    const clawMicro = Math.min(remaining, Math.max(0, balanceMicro));
    if (clawMicro > 0) {
      await applyLedger(tx, userId, balanceMicro, LEDGER_KIND.ADJUSTMENT, -clawMicro, {
        source: PROMO_SOURCE,
        refId: `${PROMO_EXPIRE_REF_PREFIX}${redemptionId}`,
        meta: { kind: "promo_expiry", redemptionId, remainingMicro: remaining },
      });
    }
    return { applied: true, clawedMicro: clawMicro };
  });
}

/**
 * Reverse a promo grant in FULL — the funding top-up was refunded/disputed, so
 * its bonus is withdrawn (policy: the bonus was conditional on the purchase
 * standing; a partial refund still voids the whole bonus). "Full" means the
 * grant minus whatever the expiry sweep already clawed. May take the wallet
 * negative — same accepted posture as clawbackForCharge; wallet-went-negative
 * fires. Idempotent on the ledger refId `clawback:<redemptionId>`.
 */
export async function clawbackPromoGrant(args: {
  userId: string;
  redemptionId: string;
  reason: "refund" | "dispute";
  meta?: Record<string, unknown> | null;
}): Promise<{ applied: boolean; clawedMicro: number; balanceMicro: number }> {
  const { userId, redemptionId, reason, meta = null } = args;
  return withWalletLock(userId, async (tx, balanceMicro) => {
    const { rows } = await tx.execute<{ amount_micro: string; expired_micro: string }>(
      sql`SELECT r.amount_micro, ${expiredClawedMicro} AS expired_micro
            FROM promo_redemption r
           WHERE r.id = ${redemptionId}::uuid AND r.user_id = ${userId}
           FOR UPDATE`
    );
    const first = rows[0];
    if (!first) return { applied: false, clawedMicro: 0, balanceMicro };
    // What expiry already took back is not clawed twice (audit F7): only the
    // part the user spent, plus any remainder still in the wallet, goes.
    const amountMicro = Math.max(
      0,
      reqNum(first.amount_micro, "amount_micro") - reqNum(first.expired_micro, "expired_micro")
    );
    if (amountMicro === 0) return { applied: false, clawedMicro: 0, balanceMicro };
    const { applied, newBalance } = await applyLedger(
      tx,
      userId,
      balanceMicro,
      LEDGER_KIND.ADJUSTMENT,
      -amountMicro,
      {
        source: PROMO_SOURCE,
        refId: `${PROMO_CLAWBACK_REF_PREFIX}${redemptionId}`,
        meta: { ...(meta ?? {}), kind: "promo_clawback", redemptionId, reason },
      }
    );
    if (applied) {
      await tx.execute(
        sql`UPDATE promo_redemption SET remaining_micro = 0 WHERE id = ${redemptionId}::uuid`
      );
    }
    return { applied, clawedMicro: applied ? amountMicro : 0, balanceMicro: newBalance };
  });
}

/**
 * What refunding the user's `provider` top-ups would make `clawbackPromoGrant`
 * take BEYOND what is still in the wallet: per bonus that a refund can find
 * (the same grant-row predicate as `bonusRedemptionsForProviderTx`) and that
 * hasn't been clawed yet, the claw (grant − expired) minus its unspent
 * remainder, i.e. the bonus already spent. The deletion refund nets it out so
 * the post-refund claw-back can't leave the wallet negative (audit F7).
 * Promo codes, the studio grant and recovered bonuses (no tx ref) are never
 * clawed by a refund, so they never count. Scoped by userId; driven by the
 * (user_id, expires_at) index, then unique (source, ref_id) lookups.
 */
export async function bonusClawExposureMicro(
  userId: string,
  provider: PaymentProviderId
): Promise<number> {
  const { rows } = await db.execute<{ exposure: string }>(sql`
    SELECT COALESCE(SUM(GREATEST(0, r.amount_micro - r.remaining_micro - ${expiredClawedMicro})), 0) AS exposure
      FROM promo_redemption r
      -- No user_id equality on the ledger joins: ref_id is r's own uuid (unique
      -- per source) and r is already this user's, while a user_id predicate
      -- makes the planner range-scan the user's whole ledger instead.
      JOIN wallet_ledger g
        ON g.source = ${PROMO_SOURCE} AND g.ref_id = r.id::text
     WHERE r.user_id = ${userId}
       AND g.amount_micro > 0
       AND g.meta->>'kind' = 'topup_bonus'
       AND g.meta->>'provider' = ${provider}
       AND g.meta->>'providerTxRef' IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM wallet_ledger c
          WHERE c.source = ${PROMO_SOURCE}
            AND c.ref_id = ${PROMO_CLAWBACK_REF_PREFIX} || r.id::text)
  `);
  return reqNum(rows[0]?.exposure ?? 0, "exposure");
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

/** One wallet whose cached balance disagrees with its ledger. `summed` is the
 * authoritative value (the ledger is append-only); `cached` is what the app
 * gated and spent against, so a non-zero delta is real money mis-stated. */
export interface BalanceDrift {
  userId: string;
  cached: number;
  summed: number;
}

export interface BalanceIntegrityReport {
  /** Wallet rows examined. */
  checked: number;
  /** Wallets that broke the invariant. Empty = the whole instance is consistent. */
  drifted: BalanceDrift[];
}

/**
 * Instance-wide form of verifyBalanceInvariant: cached balance == SUM(ledger)
 * for EVERY wallet. This is the wallet's core correctness property — the balance
 * column is only ever a cache of the append-only ledger (see applyLedger, which
 * writes both in one transaction), so any drift means a write escaped that path.
 *
 * ONE set-based query (a GROUP BY … HAVING over the join), never a per-user loop
 * — but it is still an **O(ledger rows) scan**, so it belongs on a DAILY cadence
 * (`npm run billing:integrity` from cron, or an admin opening the integrity
 * panel), NOT in the every-5-min in-process reconcile loop.
 */
export async function verifyAllBalanceInvariants(): Promise<BalanceIntegrityReport> {
  const [drift, total] = await Promise.all([
    db.execute<{ user_id: string; balance_micro: string; summed: string }>(
      sql`SELECT w.user_id, w.balance_micro, COALESCE(SUM(l.amount_micro), 0) AS summed
            FROM wallet w
            LEFT JOIN wallet_ledger l ON l.user_id = w.user_id
           GROUP BY w.user_id, w.balance_micro
          HAVING w.balance_micro <> COALESCE(SUM(l.amount_micro), 0)
           ORDER BY w.user_id`
    ),
    // Separate count: the HAVING above returns only the BROKEN rows, so it can't
    // also report how many wallets were covered (a 0-row result must read as
    // "all clean", never as "nothing looked at").
    db.execute<{ count: string }>(sql`SELECT count(*) AS count FROM wallet`),
  ]);
  return {
    checked: reqNum(total.rows[0]?.count, "wallet count"),
    drifted: drift.rows.map((r) => ({
      userId: r.user_id,
      cached: Number(r.balance_micro),
      summed: Number(r.summed),
    })),
  };
}
