// Prepaid wallet schema. Unlike usage-log (best-effort observability), these
// tables are the BILLING SOURCE OF TRUTH, so writes are transactional and errors
// propagate (see lib/billing/wallet.ts). All tables key on user_id TEXT (the
// Better Auth "user".id), set ONLY from the verified session — never the body.
//
// Money is stored as integer MICRO-USD (µUSD, 1e-6 USD) in BIGINT columns so the
// ledger-sum invariant (balance == SUM(ledger.amount_micro)) is exact integer
// arithmetic with no float drift. See lib/usage-pricing MICRO_PER_USD.
//
// Schema ownership: the wallet/ledger/reserve/payment/webhook/clawback tables and
// their indexes (incl. the partial wallet_negative_idx and the partial-unique
// wallet_ledger_source_ref_idx) are now owned by drizzle migrations
// (migrations/0000_baseline.sql). The boot-time migrator guarantees they exist.

/**
 * No-op retained so the many call sites in wallet.ts / stripe.ts need no change.
 * The billing tables are created by migrations at startup, not lazily here.
 */
export function ensureBillingTables(): Promise<void> {
  return Promise.resolve();
}
