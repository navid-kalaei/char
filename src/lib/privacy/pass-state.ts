// The Privacy Pass state machine — pure (no db, no env), so the whole lifecycle
// is unit-tested with a fake clock (`pass-state.test.ts`). State is DERIVED from
// the row and `now`; nothing stores "active" or "lapsed".
//
//   no row ............................................. none
//   ended_at set (clawback/admin) ....................... lapsed (no grace)
//   now < period_end .................................... active
//   auto_renew off and now ≥ period_end (cancelled) ..... lapsed (no grace)
//   period_end ≤ now < period_end + grace ............... grace (still entitled)
//   otherwise ........................................... lapsed
//
// Entitlement (entitlement.ts) = active OR grace.

import {
  PASS_GRACE_DAYS,
  PASS_GRACE_MS,
  PASS_RENEWAL_WARNING_MS,
  PASS_RETRY_INTERVAL_MS,
  DAY_MS,
  PRIVACY_PASS_PRICE_MICRO,
} from "@/lib/privacy/pass-config";
import type { PassState } from "@/lib/privacy/pass-schema";
import type { PassEmailKind } from "@/lib/email/templates";
import { assertNever } from "@/lib/utils";

/** The columns the state machine reads (a `privacy_pass` row satisfies it). */
export interface PassRowLike {
  periodStart: number;
  periodEnd: number;
  autoRenew: boolean;
  endedAt: number | null;
  /** Dedupe stamps — each holds the period_end it was sent for, so "once per
   *  period" needs no reset when a new period starts. */
  warnedPeriodEnd: number | null;
  graceStartedPeriodEnd: number | null;
  graceEndingPeriodEnd: number | null;
  lapsedPeriodEnd: number | null;
  lastAttemptAt: number | null;
}

export function passState(
  row: Pick<PassRowLike, "periodEnd" | "autoRenew" | "endedAt"> | null | undefined,
  now: number,
): PassState {
  if (!row) return "none";
  if (row.endedAt != null) return "lapsed";
  if (now < row.periodEnd) return "active";
  if (!row.autoRenew) return "lapsed";
  if (now < row.periodEnd + PASS_GRACE_MS) return "grace";
  return "lapsed";
}

export function isEntitledState(state: PassState): boolean {
  return state === "active" || state === "grace";
}

/** End of grace, when a grace period can still happen; else null. */
export function graceEndOf(row: Pick<PassRowLike, "periodEnd" | "autoRenew" | "endedAt"> | null | undefined): number | null {
  if (!row || row.endedAt != null || !row.autoRenew) return null;
  return row.periodEnd + PASS_GRACE_MS;
}

export type StampPatch = Partial<
  Pick<PassRowLike, "warnedPeriodEnd" | "graceStartedPeriodEnd" | "graceEndingPeriodEnd" | "lapsedPeriodEnd" | "lastAttemptAt">
>;

/** What one sweep tick needs from the outside world — injected, so a test
 *  drives the decisions with stubs and a fake clock. */
export interface SweepIo {
  /** Paid-only available balance (wallet.ts `getPaidAvailableMicro`). */
  paidAvailableMicro(): Promise<number>;
  /** Renew under the wallet lock (re-checks the row there). true = renewed;
   *  the renew path sends its own "renewed" email. `missedGrace`: the one
   *  attempt for a pass whose whole grace window passed unswept. */
  tryRenew(missedGrace?: boolean): Promise<boolean>;
  /** Claim the one-billing-notice-a-day slot for the renewal warning. false =
   *  taken today: the warning stays unstamped, so a later tick retries it. */
  claimWarningSlot(): Promise<boolean>;
  /** Persist dedupe stamps BEFORE the email they guard (at-most-once). */
  stamp(patch: StampPatch): Promise<void>;
  email(kind: PassEmailKind, data: { priceMicro?: number; date?: number; days?: number }): Promise<void>;
}

export type SweepOutcome = "skip" | "warned" | "renewed" | "grace" | "lapsed";

/**
 * One row, one tick. Emails go once per period (stamps), a grace renewal is
 * retried at most once per `PASS_RETRY_INTERVAL_MS`, and a cancelled or ended
 * pass is never retried or reminded (passState already calls it lapsed).
 */
export async function sweepPassRow(row: PassRowLike, now: number, io: SweepIo): Promise<SweepOutcome> {
  if (row.endedAt != null || !row.autoRenew) return "skip";
  const state = passState(row, now);
  switch (state) {
    case "none":
      return "skip";
    case "active": {
      if (row.periodEnd - now > PASS_RENEWAL_WARNING_MS || row.warnedPeriodEnd === row.periodEnd) return "skip";
      // Not stamped while the balance covers it: a balance that drops later in
      // the window still gets the warning.
      if ((await io.paidAvailableMicro()) >= PRIVACY_PASS_PRICE_MICRO) return "skip";
      if (!(await io.claimWarningSlot())) return "skip";
      await io.stamp({ warnedPeriodEnd: row.periodEnd });
      await io.email("renewal_warning", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: row.periodEnd });
      return "warned";
    }
    case "grace": {
      const graceEnd = row.periodEnd + PASS_GRACE_MS;
      const due = row.lastAttemptAt == null || now - row.lastAttemptAt >= PASS_RETRY_INTERVAL_MS;
      if (due && (await io.tryRenew())) return "renewed";
      const patch: StampPatch = {};
      const emails: Array<() => Promise<void>> = [];
      if (due) patch.lastAttemptAt = now;
      if (row.graceStartedPeriodEnd !== row.periodEnd) {
        patch.graceStartedPeriodEnd = row.periodEnd;
        emails.push(() =>
          io.email("grace_started", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: graceEnd, days: PASS_GRACE_DAYS }),
        );
      }
      if (graceEnd - now <= DAY_MS && row.graceEndingPeriodEnd !== row.periodEnd) {
        patch.graceEndingPeriodEnd = row.periodEnd;
        emails.push(() => io.email("grace_ending", { priceMicro: PRIVACY_PASS_PRICE_MICRO, date: graceEnd }));
      }
      if (Object.keys(patch).length > 0) await io.stamp(patch);
      for (const send of emails) await send();
      return "grace";
    }
    case "lapsed": {
      if (row.lapsedPeriodEnd === row.periodEnd) return "skip";
      // Grace never observed for this period (the sweep was down longer than
      // grace): one renewal attempt, continuing from the old period end, before
      // calling it lapsed — a covered balance must not lapse unattempted.
      if (row.graceStartedPeriodEnd !== row.periodEnd && (await io.tryRenew(true))) return "renewed";
      await io.stamp({ lapsedPeriodEnd: row.periodEnd });
      await io.email("lapsed", { priceMicro: PRIVACY_PASS_PRICE_MICRO });
      return "lapsed";
    }
    default:
      return assertNever(state);
  }
}
