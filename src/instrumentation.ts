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
      // FAIL FAST: never serve traffic against an unmigrated/partial schema (a
      // half-applied migration, or a fresh DB not yet bootstrapped). Crash the
      // boot so the orchestrator restarts — recovering a transient DB hiccup, and
      // keeping a genuinely-broken migration visibly DOWN instead of silently
      // serving a broken schema. The clean prod path is `npm run db:setup` (or
      // db:migrate) as a one-off BEFORE boot. Escape hatch: CHAR_MIGRATE_NONFATAL=1.
      console.error("[instrumentation] migrations failed at boot — refusing to start:", err);
      if (process.env.CHAR_MIGRATE_NONFATAL === "1") {
        console.error("[instrumentation] CHAR_MIGRATE_NONFATAL=1 — booting anyway (unsafe).");
      } else {
        throw err;
      }
    }
    // Optional in-process wallet-settle reconciliation. OFF by default — prod can
    // instead run `npm run billing:reconcile` from external cron. Lives in a
    // separate node-only module imported INLINE here so webpack prunes it (and
    // its pg/crypto deps) from the edge/client builds — see instrumentation-node.ts.
    const { startReconcileLoop } = await import("./instrumentation-node");
    startReconcileLoop();
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

// Captures errors thrown inside the React Server Components / route render
// pipeline (these never reach our try/catch + logUpstreamError path).
export const onRequestError = Sentry.captureRequestError;
