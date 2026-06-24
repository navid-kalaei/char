// Next.js instrumentation hook. Loads the right Sentry/GlitchTip init for the
// active runtime at server startup. Enabled via experimental.instrumentationHook
// in next.config.mjs (required on Next 14). All inits no-op without a DSN.
import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
    // Apply pending Drizzle migrations at boot. This is the in-process schema
    // mechanism for dev and a safety net in prod (the deploy can also run
    // `npm run db:migrate` as a one-off before boot). Idempotent + advisory-locked
    // (src/db/migrate.ts), so concurrent boots apply exactly once. Replaces the
    // former ensureUserColumns() band-aid — those columns are now migration 0001.
    try {
      const { runMigrations } = await import("./db/migrate");
      await runMigrations();
    } catch (err) {
      // Non-fatal (mirrors the old band-aid): log loudly and let the server boot
      // so a transient DB hiccup doesn't crash-loop. Run db:migrate to recover.
      console.error("[instrumentation] migrations failed at boot:", err);
    }
    // Optional in-process wallet-settle reconciliation. OFF by default — prod can
    // instead run `npm run billing:reconcile` from external cron. When the
    // interval env is set, sweep on that cadence; a Postgres try-advisory-lock
    // makes exactly one instance in a fleet do the work each tick (others skip).
    startReconcileLoop();
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

// Captures errors thrown inside the React Server Components / route render
// pipeline (these never reach our try/catch + logUpstreamError path).
export const onRequestError = Sentry.captureRequestError;

// Distinct from the migration lock — coordinates the reconcile sweep across a
// fleet so only one instance sweeps per tick.
const RECONCILE_LOCK_KEY = 4915_2027;

function startReconcileLoop() {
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
