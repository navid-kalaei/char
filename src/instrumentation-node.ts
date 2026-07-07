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

// The in-process sweep runs ON by default (audit #23): it's the backstop for
// both a leaked reserve (a config throw before settle) and the fire-and-forget
// settle (a post-stream DB hiccup that bills nothing). 5 min pairs with the
// 15-min grace window — a leak clears within ~grace+5min. Explicit
// CHAR_RECONCILE_INTERVAL_MS=0 opts out (e.g. when running billing:reconcile
// from external cron instead); any positive value overrides the cadence.
const DEFAULT_RECONCILE_INTERVAL_MS = 300_000;

/**
 * In-process wallet-settle reconciliation. ON by default; set
 * CHAR_RECONCILE_INTERVAL_MS=0 to disable (prod can instead run
 * `npm run billing:reconcile` from external cron). Sweeps on the configured
 * cadence; a Postgres try-advisory-lock makes exactly one instance in a fleet
 * do the work each tick (others skip). Safe to run alongside the normal settle:
 * settleTurn is idempotent (ledger unique (source, ref_id) + held/expired status
 * guard) and the sweep only touches reserves older than the grace window.
 */
export function startReconcileLoop() {
  const raw = process.env.CHAR_RECONCILE_INTERVAL_MS;
  const intervalMs =
    raw === undefined || raw === "" ? DEFAULT_RECONCILE_INTERVAL_MS : Number(raw);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return; // explicit 0/invalid = off
  const graceMinutes = Number(process.env.CHAR_RECONCILE_GRACE_MIN) || 15;
  const abandonMinutes = Number(process.env.CHAR_RECONCILE_ABANDON_MIN) || 60;
  const limit = Number(process.env.CHAR_RECONCILE_LIMIT) || 500;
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
        const r = await reconcileUnsettledReserves({ graceMinutes, abandonMinutes, limit });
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
