// One-shot wallet-settle reconciliation. Finds managed turns whose fire-and-
// forget settle (chat/route.ts) never debited — a post-stream DB hiccup or a
// process restart leaves the reserve held-but-unsettled though the user got real
// inference char paid for upstream — and finishes them EXACTLY from the durable
// settle anchor on the reserve row. Un-metered (no output) holds past the longer
// abandon window are released without a charge.
//
//   npm run billing:reconcile                 (needs DATABASE_URL / .env.local + DB up)
//   CHAR_RECONCILE_GRACE_MIN=15 CHAR_RECONCILE_ABANDON_MIN=60 npm run billing:reconcile
//
// Wire to external cron / a deploy sidecar (e.g. every 5 min). Idempotent — a
// second run debits nothing (the ledger's (source, ref_id) unique holds). Exits
// 0 on a clean sweep (even when it fixes leaks); non-zero ONLY on its own crash.
//
// load-env MUST be the first import: it populates DATABASE_URL before the wallet
// module's pg Pool constructs eagerly at import time.
import "../src/db/load-env.ts";
import { reconcileUnsettledReserves } from "../src/lib/billing/wallet.ts";
import { DEFAULT_GRACE_MIN, DEFAULT_ABANDON_MIN } from "../src/lib/billing/timing.ts";
import { pgPool } from "../src/lib/auth/db.ts";

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m billing:reconcile — DATABASE_URL not set / .env.local not found");
    return;
  }
  // Defaults come from the shared timing module (audit #9a); reconcile re-clamps
  // so an override below RESERVE_TTL still can't break the ordering.
  const graceMinutes = num(process.env.CHAR_RECONCILE_GRACE_MIN, DEFAULT_GRACE_MIN);
  const abandonMinutes = num(process.env.CHAR_RECONCILE_ABANDON_MIN, DEFAULT_ABANDON_MIN);
  const limit = num(process.env.CHAR_RECONCILE_LIMIT, 500);

  const started = Date.now();
  const r = await reconcileUnsettledReserves({ graceMinutes, abandonMinutes, limit });
  const ms = Date.now() - started;
  const usd = (r.debitedMicro / 1_000_000).toFixed(4);
  console.log(
    `[billing:reconcile] scanned=${r.scanned} reconciled=${r.reconciled} ` +
      `abandoned=${r.abandoned} debited=$${usd} (grace=${graceMinutes}m abandon=${abandonMinutes}m, ${ms}ms)`
  );
}

main()
  .then(() => pgPool.end())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error("[billing:reconcile] failed:", err);
    await pgPool.end().catch(() => {});
    process.exit(1);
  });
