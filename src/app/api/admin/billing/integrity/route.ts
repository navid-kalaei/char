import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { userLabelsById } from "@/lib/auth/user-refs";
import { verifyAllBalanceInvariants } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A drifted wallet is an emergency, not a list to page through — render a bounded
// sample and let `driftedCount` carry the true size (the daily in-process
// integrity loop — startBalanceIntegrityLoop — alerts on every one of them).
const MAX_DRIFT_ROWS = 50;

/** One drifted wallet, in USD. */
export interface DriftRow {
  userId: string;
  /** null when the wallet's user row is gone — the panel falls back to the id. */
  email: string | null;
  cachedUsd: number;
  summedUsd: number;
  /** Positive = the cache over-states the ledger; negative = it under-states it. */
  deltaUsd: number;
}

/** The GET response — named so the admin panel imports it instead of re-typing it. */
export interface IntegrityResponse {
  checked: number;
  driftedCount: number;
  drifted: DriftRow[];
}

/**
 * Admin ledger-integrity check: does every wallet's cached balance still equal
 * SUM(its ledger)? Read-only, admin-gated (withAdmin — never a hand-rolled role
 * check; it's also the 2FA gate). No user input: the scan covers every wallet.
 *
 * This is an O(ledger rows) scan — it runs on demand when an admin opens the
 * panel, daily in-process (startBalanceIntegrityLoop), and from the standalone
 * `npm run billing:integrity` cron. It is deliberately NOT in the 5-minute
 * reconcile loop.
 */
export const GET = withAdmin(async (_req, _ctx, _userId) => {
  const { checked, drifted } = await verifyAllBalanceInvariants();
  const sample = drifted.slice(0, MAX_DRIFT_ROWS);
  // §10 A2 at the wire: the invariant scan keys on the wallet's uuid; the admin
  // panel speaks user.short_id. Uuid falls back to itself. The email rides on
  // the row so the panel never needs the user table to label it.
  const labels = await userLabelsById(sample.map((d) => d.userId));
  const payload: IntegrityResponse = {
    checked,
    driftedCount: drifted.length,
    drifted: sample.map((d) => ({
      userId: labels.get(d.userId)?.ref ?? d.userId,
      email: labels.get(d.userId)?.email ?? null,
      cachedUsd: d.cached / MICRO_PER_USD,
      summedUsd: d.summed / MICRO_PER_USD,
      // Positive = the cache over-states the ledger (the user was credited money
      // no ledger row backs); negative = it under-states it.
      deltaUsd: (d.cached - d.summed) / MICRO_PER_USD,
    })),
  };
  return NextResponse.json(payload);
});
