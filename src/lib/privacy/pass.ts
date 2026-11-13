// The Privacy Pass — a wallet-debited 30-day pass for private chats
// (docs/roadmap/engineering/private-encrypted-chats.md §11.1, §11.2, §11.4).
//
// Money: ONE paid-only ledger debit per period through the wallet
// (`withPaidOnlyDebit` — never promo/welcome credit), idempotent on
// (source 'privacy_pass', refId `${userId}:${periodStartMs}`), written in the
// SAME locked transaction as the row it buys. No Stripe subscription, no
// auto top-up. State is derived (pass-state.ts); every query is keyed by the
// caller's own userId.

import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { db, privacyPass } from "@/db/index";
import { user as userTable } from "@/db/schema/auth";
import { getPaidAvailableMicro, getPaidBalanceMicro, withPaidOnlyDebit } from "@/lib/billing/wallet";
import { privateChatsEnabled } from "@/lib/chat/private-chat";
import { claimRenewalWarningSlot, sendPassEmail } from "@/lib/privacy/pass-emails";
import {
  PASS_PERIOD_MS,
  PASS_RENEWAL_WARNING_MS,
  PRIVACY_PASS_PRICE_MICRO,
  PRIVACY_PASS_SOURCE,
} from "@/lib/privacy/pass-config";
import type { PassView } from "@/lib/privacy/pass-schema";
import { graceEndOf, isEntitledState, passState, sweepPassRow, type SweepOutcome } from "@/lib/privacy/pass-state";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";

export { passState };

type PassRow = typeof privacyPass.$inferSelect;

async function readPassRow(userId: string): Promise<PassRow | null> {
  const rows = await db.select().from(privacyPass).where(eq(privacyPass.userId, userId)).limit(1);
  return rows[0] ?? null;
}

/** Read from the user row, not the session cookie: Better Auth's cookie cache
 *  can be minutes stale right after the user enrols. Keyed by the session's id. */
async function twoFactorEnabledFor(userId: string): Promise<boolean> {
  const rows = await db
    .select({ on: userTable.twoFactorEnabled })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);
  return rows[0]?.on === true;
}

function toView(row: PassRow | null, now: number, paidAvailableMicro: number, twoFactorEnabled: boolean): PassView {
  return {
    state: passState(row, now),
    periodEnd: row?.periodEnd ?? null,
    graceEnd: graceEndOf(row),
    autoRenew: row?.autoRenew ?? false,
    priceMicro: PRIVACY_PASS_PRICE_MICRO,
    paidAvailableMicro,
    coversRenewal: paidAvailableMicro >= PRIVACY_PASS_PRICE_MICRO,
    twoFactorEnabled,
    available: privateChatsEnabled(),
  };
}

export async function getPassView(userId: string, now: number = Date.now()): Promise<PassView> {
  const [row, paid, tfa] = await Promise.all([
    readPassRow(userId),
    getPaidAvailableMicro(userId),
    twoFactorEnabledFor(userId),
  ]);
  return toView(row, now, paid, tfa);
}

type RenewOutcome =
  | { kind: "renewed"; periodEnd: number; continued: boolean }
  | { kind: "already" }
  | { kind: "not_in_grace" }
  | { kind: "insufficient"; paidAvailableMicro: number };

/**
 * The ONE debit-and-extend path. Under the wallet lock, the row is re-read
 * FOR UPDATE, so two concurrent purchases — or a purchase racing the sweep —
 * debit once (the ledger key is the second belt).
 *  - "purchase": active → already (no debit); grace → continue the period
 *    (start = old period_end); none/lapsed/ended → a new period at `now`.
 *  - "grace_only" (sweep, top-up hook): renews ONLY a pass in grace.
 *  - "missed_grace" (sweep): a pass that lapsed with grace never observed
 *    (sweep downtime > grace) — one attempt, a new period starting at `now`.
 */
async function renewLocked(
  userId: string,
  mode: "purchase" | "grace_only" | "missed_grace",
  now: number,
  /** Ledger meta only — idempotency comes from the active-state check under
   *  the lock (and the period's ledger key), not from this key. */
  purchase?: { attemptKey: string; consentAt: number },
): Promise<RenewOutcome> {
  return withPaidOnlyDebit(userId, async ({ tx, debitPaidOnly }) => {
    const rows = await tx.select().from(privacyPass).where(eq(privacyPass.userId, userId)).for("update");
    const row = rows[0] ?? null;
    const state = passState(row, now);
    if (mode === "purchase" && state === "active") return { kind: "already" as const };
    if (mode === "grace_only" && state !== "grace") return { kind: "not_in_grace" as const };
    const missed =
      state === "lapsed" && row?.autoRenew === true && row.endedAt == null && row.graceStartedPeriodEnd !== row.periodEnd;
    if (mode === "missed_grace" && !missed) return { kind: "not_in_grace" as const };
    // Only a renewal IN grace continues from the old period_end. A missed-grace
    // renewal starts at `now`: continuing would sell a period that began (and,
    // after a long gap, already ended) in the past — and the next tick would see
    // that period as "missed" again and debit once more, per period, forever.
    const continued = state === "grace" && row !== null;
    const periodStart = continued ? row.periodEnd : now;
    const periodEnd = periodStart + PASS_PERIOD_MS;
    const debit = await debitPaidOnly({
      amountMicro: PRIVACY_PASS_PRICE_MICRO,
      source: PRIVACY_PASS_SOURCE,
      refId: `${userId}:${periodStart}`,
      cogs: { kind: "none", reason: "no_cogs" },
      // consentAt: the express consent (§6.1) recorded on the receipt's own row.
      meta: { kind: PRIVACY_PASS_SOURCE, periodStart, periodEnd, ...(purchase ?? {}) },
    });
    if (!debit.ok) return { kind: "insufficient" as const, paidAvailableMicro: debit.paidAvailableMicro };
    // applied:false = this period's debit already exists (a replay): nothing
    // new was bought, so extend nothing and send no receipt.
    if (!debit.applied) return { kind: "already" as const };
    const set = {
      periodStart,
      periodEnd,
      priceMicro: PRIVACY_PASS_PRICE_MICRO,
      endedAt: null,
      endedReason: null,
      lastAttemptAt: null,
      updatedAt: now,
    };
    await tx
      .insert(privacyPass)
      .values({ userId, ...set, autoRenew: true, createdAt: now })
      // A purchase turns auto-renew back on; a grace renewal keeps it as is (on).
      .onConflictDoUpdate({ target: privacyPass.userId, set: mode === "purchase" ? { ...set, autoRenew: true } : set });
    return { kind: "renewed" as const, periodEnd, continued };
  });
}

export type PurchaseResult =
  | { kind: "activated"; view: PassView }
  | { kind: "already"; view: PassView }
  | { kind: "unavailable" }
  | { kind: "two_factor_required" }
  | { kind: "insufficient"; requiredMicro: number; paidAvailableMicro: number };

/** Buy or renew. Launch switch, then 2FA, BEFORE the wallet is touched — the
 *  fee is never taken for a pass that cannot activate. */
export async function purchaseOrRenewPass(
  userId: string,
  opts: { attemptKey: string; consentAt: number },
  now: number = Date.now(),
): Promise<PurchaseResult> {
  if (!privateChatsEnabled()) return { kind: "unavailable" };
  if (!(await twoFactorEnabledFor(userId))) return { kind: "two_factor_required" };
  const out = await renewLocked(userId, "purchase", now, opts);
  switch (out.kind) {
    case "already":
    case "not_in_grace": // unreachable in purchase mode
      return { kind: "already", view: await getPassView(userId, now) };
    case "insufficient":
      return { kind: "insufficient", requiredMicro: PRIVACY_PASS_PRICE_MICRO, paidAvailableMicro: out.paidAvailableMicro };
    case "renewed":
      await sendPassEmail(userId, out.continued ? "renewed" : "activated", {
        priceMicro: PRIVACY_PASS_PRICE_MICRO,
        date: out.periodEnd,
      });
      return { kind: "activated", view: await getPassView(userId, now) };
    default:
      return assertNever(out);
  }
}

/** Cancel (`false`) stops the next debit: the pass runs to period_end, no
 *  refund, then lapses with no grace. Turning it back on (`true`) works only
 *  while the period is still running — after that the user presses Renew (a
 *  late re-enable must not resurrect the grace window it had given up). */
export async function setAutoRenew(userId: string, on: boolean, now: number = Date.now()): Promise<PassView> {
  const base = and(eq(privacyPass.userId, userId), isNull(privacyPass.endedAt));
  if (on) {
    await db
      .update(privacyPass)
      .set({ autoRenew: true, updatedAt: now })
      .where(and(base, sql`${privacyPass.periodEnd} > ${now}`));
  } else {
    const row = await readPassRow(userId);
    if (row && isEntitledState(passState(row, now))) {
      const changed = await db
        .update(privacyPass)
        .set({ autoRenew: false, updatedAt: now })
        .where(and(base, eq(privacyPass.autoRenew, true)))
        .returning({ periodEnd: privacyPass.periodEnd });
      const first = changed[0];
      // A cancel during grace ends the pass NOW (passState: cancelled + past
      // period_end = lapsed), so it gets the ended notice, not "keeps working".
      if (first) {
        if (first.periodEnd > now) await sendPassEmail(userId, "cancelled", { date: first.periodEnd });
        else await sendPassEmail(userId, "lapsed", { priceMicro: PRIVACY_PASS_PRICE_MICRO });
      }
    }
  }
  return getPassView(userId, now);
}

/** Top-up hook (stripe.ts, nowpayments.ts): a pass IN GRACE renews at once; a
 *  lapsed one does not (the user presses Renew, gap 6). Never throws. */
export async function renewPassIfInGrace(userId: string, now: number = Date.now()): Promise<boolean> {
  try {
    if (!privateChatsEnabled()) return false;
    // Cheap pre-check outside the lock: almost every top-up is not in grace.
    if (passState(await readPassRow(userId), now) !== "grace") return false;
    const out = await renewLocked(userId, "grace_only", now);
    if (out.kind !== "renewed") return false;
    await sendPassEmail(userId, "renewed", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: out.periodEnd });
    return true;
  } catch (err) {
    reportError("privacy-pass.topup-renew", err, { userId });
    return false;
  }
}

/** End an entitled pass NOW (no grace) — a refund/chargeback clawback took the
 *  wallet negative (§11.1). Idempotent: an already-ended or lapsed pass is left
 *  alone and gets no email. */
export async function endPassForClawback(userId: string, now: number = Date.now()): Promise<boolean> {
  const row = await readPassRow(userId);
  if (!row || !isEntitledState(passState(row, now))) return false;
  const ended = await db
    .update(privacyPass)
    .set({ endedAt: now, endedReason: "clawback", updatedAt: now })
    .where(and(eq(privacyPass.userId, userId), isNull(privacyPass.endedAt)))
    .returning({ userId: privacyPass.userId });
  if (ended.length === 0) return false;
  await sendPassEmail(userId, "ended_clawback", {});
  return true;
}

/** The webhook / negative-adjust hook: after a refund/dispute clawback (and its
 *  bonus claw), end the pass when PAID money (balance − promo remaining) is now
 *  negative — promo must not absorb a clawback of the money that bought it.
 *  Holds are not subtracted: a transient turn hold must not end a pass.
 *  Best-effort, never throws. */
export async function endPassIfOverdrawn(userId: string): Promise<void> {
  try {
    if ((await getPaidBalanceMicro(userId)) < 0) await endPassForClawback(userId);
  } catch (err) {
    reportError("privacy-pass.clawback-end", err, { userId });
  }
}

/** Rows per page; a tick keyset-pages (period_end, user_id) through ALL due rows.
 *  ponytail: privacy_pass_due_idx is on period_end only, so each page sorts the
 *  due range (EXPLAINed at 200k rows: index scan + small sort); add user_id to
 *  the index if a due backlog ever runs to tens of thousands. */
const SWEEP_BATCH = 500;

export type PassSweepResult = Record<SweepOutcome, number> & { scanned: number; failed: number };

/**
 * The hourly job body (instrumentation-node `startPrivacyPassLoop`, fleet-
 * locked). Exported with an explicit clock so a suite can drive a lifecycle.
 * Never throws: a per-user failure is reported and that row retries next tick.
 */
export async function runPrivacyPassSweep(opts: { now?: number } = {}): Promise<PassSweepResult> {
  const now = opts.now ?? Date.now();
  const out: PassSweepResult = { scanned: 0, failed: 0, skip: 0, warned: 0, renewed: 0, grace: 0, lapsed: 0 };
  // Switch off = no new money taken for a feature nobody can use.
  if (!privateChatsEnabled()) return out;
  let after: { periodEnd: number; userId: string } | null = null;
  for (;;) {
    let rows: PassRow[];
    try {
      // Served by privacy_pass_due_idx (its WHERE is this one's first three terms).
      rows = await db
        .select()
        .from(privacyPass)
        .where(
          and(
            isNull(privacyPass.endedAt),
            eq(privacyPass.autoRenew, true),
            sql`${privacyPass.lapsedPeriodEnd} IS DISTINCT FROM ${privacyPass.periodEnd}`,
            lte(privacyPass.periodEnd, now + PASS_RENEWAL_WARNING_MS),
            // Second guard behind retireDeletedUser/banUser turning auto-renew
            // off: never charge a deleted (row gone) or banned account.
            sql`EXISTS (SELECT 1 FROM ${userTable} WHERE ${userTable.id} = ${privacyPass.userId} AND ${userTable.banned} IS NOT TRUE)`,
            after
              ? sql`${privacyPass.periodEnd} >= ${after.periodEnd} AND (${privacyPass.periodEnd} > ${after.periodEnd} OR ${privacyPass.userId} > ${after.userId})`
              : undefined,
          ),
        )
        .orderBy(privacyPass.periodEnd, privacyPass.userId)
        .limit(SWEEP_BATCH);
    } catch (err) {
      reportError("privacy-pass.sweep", err);
      return out;
    }
    await sweepRows(rows, now, out);
    const last = rows.at(-1);
    if (rows.length < SWEEP_BATCH || !last) return out;
    after = { periodEnd: last.periodEnd, userId: last.userId };
  }
}

async function sweepRows(rows: PassRow[], now: number, out: PassSweepResult): Promise<void> {
  for (const row of rows) {
    out.scanned++;
    const userId = row.userId;
    try {
      const outcome = await sweepPassRow(row, now, {
        paidAvailableMicro: () => getPaidAvailableMicro(userId),
        claimWarningSlot: () => claimRenewalWarningSlot(userId),
        tryRenew: async (missedGrace) => {
          const r = await renewLocked(userId, missedGrace ? "missed_grace" : "grace_only", now);
          if (r.kind === "renewed") {
            await sendPassEmail(userId, "renewed", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: r.periodEnd });
            return true;
          }
          // Renewed or cancelled elsewhere since the scan: nothing left to do in
          // grace, so no grace email for a pass that is no longer in it.
          return r.kind !== "insufficient";
        },
        stamp: async (patch) => {
          await db
            .update(privacyPass)
            .set({ ...patch, updatedAt: now })
            .where(eq(privacyPass.userId, userId));
        },
        email: (kind, data) => sendPassEmail(userId, kind, data),
      });
      out[outcome]++;
    } catch (err) {
      out.failed++;
      reportError("privacy-pass.sweep", err, { userId });
    }
  }
}
