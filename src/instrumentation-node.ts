// Node-only boot work for the instrumentation hook. Kept in a SEPARATE module
// (not inlined in instrumentation.ts) so it is reached ONLY through the
// inline-guarded `await import("./instrumentation-node")` in register() — Next
// prunes that import from the edge/client builds, so webpack never traces the
// Postgres driver (pg → fs/path/pg-native) or `crypto` into a non-node bundle.
// (A top-level definition in instrumentation.ts is NOT pruned and 500s every
// route in dev; see the matching migrations import for the pattern.)

// Distinct from the migration lock — coordinates the reconcile sweep across a
// fleet so only one instance sweeps per tick.
const RECONCILE_LOCK_KEY = 4915_2027;

/**
 * Optional in-process wallet-settle reconciliation. OFF by default — prod can
 * instead run `npm run billing:reconcile` from external cron. When the interval
 * env is set, sweep on that cadence; a Postgres try-advisory-lock makes exactly
 * one instance in a fleet do the work each tick (others skip).
 */
export function startReconcileLoop() {
  const intervalMs = Number(process.env.CHAR_RECONCILE_INTERVAL_MS);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return; // off by default
  const graceMinutes = Number(process.env.CHAR_RECONCILE_GRACE_MIN) || 15;
  const abandonMinutes = Number(process.env.CHAR_RECONCILE_ABANDON_MIN) || 60;
  let running = false; // skip a tick if the previous sweep is still in flight

  const tick = async () => {
    if (running) return;
    running = true;
    const { pgPool } = await import("./lib/auth/db");
    const client = await pgPool.connect();
    try {
      // try-lock (non-blocking): if another instance holds it, skip this tick.
      const { rows } = await client.query<{ got: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS got",
        [RECONCILE_LOCK_KEY]
      );
      if (!rows[0]?.got) return;
      try {
        const { reconcileUnsettledReserves } = await import("./lib/billing/wallet");
        const r = await reconcileUnsettledReserves({ graceMinutes, abandonMinutes });
        if (r.reconciled || r.abandoned) {
          console.warn(
            `[reconcile-loop] reconciled=${r.reconciled} abandoned=${r.abandoned} debited=${r.debitedMicro}µUSD`
          );
        }
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [RECONCILE_LOCK_KEY]).catch(() => {});
      }
    } catch (err) {
      console.error("[reconcile-loop] sweep failed (will retry next tick):", err);
    } finally {
      client.release();
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.(); // never keep the process alive just for the sweep
  console.log(`[reconcile-loop] enabled — every ${Math.round(intervalMs / 1000)}s`);
}
