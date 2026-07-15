// Wallet ledger-integrity check — the periodic backstop for the wallet's core
// correctness property: for EVERY wallet, `wallet.balance_micro` (the cache the
// gate spends against) must equal SUM(`wallet_ledger.amount_micro`) (the
// append-only truth). applyLedger writes both in one transaction, so drift means
// a balance write escaped that path — money mis-stated, silently, until someone
// looks. This is what looks.
//
//   npm run billing:integrity                 (needs DATABASE_URL / .env.local + DB up)
//
// A SIBLING of billing-reconcile.ts, deliberately NOT folded into the 5-min
// in-process reconcile sweep: this is an O(ledger rows) scan and belongs on a
// DAILY cadence. That daily run happens automatically in-process by default
// (startBalanceIntegrityLoop in src/instrumentation-node.ts); this standalone
// twin is for when you'd rather drive it from external cron (set
// CHAR_INTEGRITY_INTERVAL_MS=0 to turn the in-process loop off and use this).
//
// Exit codes are the monitoring contract:
//   0 — every wallet reconciles (or the DB isn't configured → loud SKIP).
//   1 — DRIFT FOUND, or the check itself crashed. Cron must page on this.
// Each drifted wallet also fires alertPaymentAnomaly('wallet-balance-drift', …)
// → container log + Sentry/GlitchTip, the same channel as 'wallet-went-negative'.
//
// load-env MUST be the first import: it populates DATABASE_URL before the wallet
// module's pg Pool constructs eagerly at import time.
import "../src/db/load-env.ts";
import { verifyAllBalanceInvariants } from "../src/lib/billing/wallet.ts";
import { MICRO_PER_USD } from "../src/lib/billing/usage-pricing.ts";
import { pgPool } from "../src/lib/auth/db.ts";

async function main(): Promise<number> {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m billing:integrity — DATABASE_URL not set / .env.local not found");
    return 0;
  }

  const started = Date.now();
  const { checked, drifted } = await verifyAllBalanceInvariants();
  const ms = Date.now() - started;

  if (drifted.length === 0) {
    console.log(`[billing:integrity] ok — ${checked} wallet(s) reconcile with their ledger (${ms}ms)`);
    return 0;
  }

  // Alert per drifted wallet, not once for the batch: each is its own money
  // anomaly and needs its own trace. Imported lazily so the Sentry SDK only
  // loads on the path that actually reports (matching wallet.ts).
  const { alertPaymentAnomaly } = await import("../src/lib/report-error.ts");
  for (const d of drifted) {
    alertPaymentAnomaly("wallet-balance-drift", {
      userId: d.userId,
      cached: d.cached,
      summed: d.summed,
      deltaMicro: d.cached - d.summed,
    });
  }
  const usd = (m: number) => (m / MICRO_PER_USD).toFixed(4);
  console.error(
    `[billing:integrity] \x1b[31mDRIFT\x1b[0m — ${drifted.length} of ${checked} wallet(s) disagree with their ledger (${ms}ms):`
  );
  for (const d of drifted) {
    console.error(
      `  user=${d.userId} cached=$${usd(d.cached)} summed=$${usd(d.summed)} delta=$${usd(d.cached - d.summed)}`
    );
  }
  return 1;
}

main()
  .then(async (code) => {
    await pgPool.end().catch(() => {});
    process.exit(code);
  })
  .catch(async (err) => {
    console.error("[billing:integrity] failed:", err);
    await pgPool.end().catch(() => {});
    process.exit(1);
  });
