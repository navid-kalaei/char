// Prepaid wallet schema. Unlike usage-log (best-effort observability), these
// tables are the BILLING SOURCE OF TRUTH, so writes are transactional and
// errors propagate (see lib/billing/wallet.ts). There's no migration framework
// in this app, so the tables are created lazily and idempotently on first use
// (CREATE TABLE/INDEX IF NOT EXISTS), mirroring lib/usage-log.ts and the
// raw-pgPool pattern in lib/auth/auth.ts. All tables key on user_id TEXT (the
// Better Auth "user".id), set ONLY from the verified session — never the body.
//
// Money is stored as integer MICRO-USD (µUSD, 1e-6 USD) in BIGINT columns so the
// ledger-sum invariant (balance == SUM(ledger.amount_micro)) is exact integer
// arithmetic with no float drift. See lib/usage-pricing MICRO_PER_USD.

import { pgPool } from "../auth/db";

// wallet: one row per user. balance_micro is a CACHE of the append-only ledger,
// updated in the SAME transaction as every ledger insert (see wallet.ts). It
// must always equal SUM(wallet_ledger.amount_micro) for the user — verifiable.
const CREATE_WALLET = `
  CREATE TABLE IF NOT EXISTS wallet (
    user_id       TEXT        PRIMARY KEY,
    balance_micro BIGINT      NOT NULL DEFAULT 0,
    currency      TEXT        NOT NULL DEFAULT 'USD',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;

// wallet_ledger: append-only (never UPDATE/DELETE). Signed amounts:
// credit/refund/adjustment are positive, debit/chargeback are negative, so the
// balance is exactly SUM(amount_micro). balance_after_micro is an audit snapshot
// of the wallet balance right after this entry was applied.
const CREATE_LEDGER = `
  CREATE TABLE IF NOT EXISTS wallet_ledger (
    id                  UUID        PRIMARY KEY,
    user_id             TEXT        NOT NULL,
    kind                TEXT        NOT NULL,
    amount_micro        BIGINT      NOT NULL,
    balance_after_micro BIGINT      NOT NULL,
    source              TEXT,
    ref_id              TEXT,
    meta                JSONB CONSTRAINT wallet_ledger_meta_obj CHECK (meta IS NULL OR jsonb_typeof(meta) = 'object'),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
const CREATE_LEDGER_USER_IDX = `
  CREATE INDEX IF NOT EXISTS wallet_ledger_user_idx
    ON wallet_ledger (user_id, created_at DESC)`;
// Guards against double-applying an idempotent event (a top-up credit, a
// settle debit): one ledger row per (source, ref_id) when ref_id is present.
const CREATE_LEDGER_REF_IDX = `
  CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_source_ref_idx
    ON wallet_ledger (source, ref_id)
    WHERE ref_id IS NOT NULL`;

// wallet_reserve: ephemeral pre-flight holds. NOT ledger rows (unsettled money),
// so they can never make the balance drift. Available-to-spend =
// balance_micro − SUM(amount_micro WHERE status='held').
const CREATE_RESERVE = `
  CREATE TABLE IF NOT EXISTS wallet_reserve (
    id           UUID        PRIMARY KEY,
    user_id      TEXT        NOT NULL,
    amount_micro BIGINT      NOT NULL,
    model        TEXT,
    chat_id      TEXT,
    status       TEXT        NOT NULL DEFAULT 'held',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    settled_at   TIMESTAMPTZ
  )`;
const CREATE_RESERVE_IDX = `
  CREATE INDEX IF NOT EXISTS wallet_reserve_held_idx
    ON wallet_reserve (user_id, status)`;

// payment_topup: one row per top-up attempt. provider_ref = the Stripe Checkout
// Session id. UNIQUE(provider, provider_ref) makes webhook handling idempotent.
const CREATE_TOPUP = `
  CREATE TABLE IF NOT EXISTS payment_topup (
    id           UUID        PRIMARY KEY,
    user_id      TEXT        NOT NULL,
    provider     TEXT        NOT NULL,
    provider_ref TEXT        NOT NULL,
    amount_micro BIGINT      NOT NULL,
    status       TEXT        NOT NULL DEFAULT 'created',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (provider, provider_ref)
  )`;

// payment_customer: maps a user to their provider customer id (Stripe customer,
// later a PayPal payer). One row per (user, provider).
const CREATE_CUSTOMER = `
  CREATE TABLE IF NOT EXISTS payment_customer (
    user_id      TEXT NOT NULL,
    provider     TEXT NOT NULL,
    customer_ref TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, provider)
  )`;

// webhook_event: idempotency + audit. The PK dedupes replayed/duplicate events
// so a given provider event is processed (and credits the wallet) at most once.
const CREATE_WEBHOOK_EVENT = `
  CREATE TABLE IF NOT EXISTS webhook_event (
    provider    TEXT        NOT NULL,
    event_id    TEXT        NOT NULL,
    type        TEXT        NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, event_id)
  )`;

// clawback_review: admin triage log for refund/chargeback ledger entries. The
// ledger is append-only, so "this clawback has been reviewed" lives here instead
// of mutating the entry. A clawback (keyed by its ledger (source, ref_id) =
// (provider, event.id)) is reviewed iff a row exists. NOT money — purely audit.
const CREATE_CLAWBACK_REVIEW = `
  CREATE TABLE IF NOT EXISTS clawback_review (
    source      TEXT        NOT NULL,
    ref_id      TEXT        NOT NULL,
    reviewed_by TEXT        NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note        TEXT,
    PRIMARY KEY (source, ref_id)
  )`;
// Cheap lookup for the risk view's "negative-balance users" query.
const CREATE_WALLET_NEGATIVE_IDX = `
  CREATE INDEX IF NOT EXISTS wallet_negative_idx
    ON wallet (balance_micro)
    WHERE balance_micro < 0`;

// Memoize the PROMISE (not a boolean) so concurrent first-callers await one DDL
// run; reset on failure so a transient error (DB not ready at boot) retries.
let ensurePromise: Promise<void> | null = null;
export function ensureBillingTables(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pgPool.query(CREATE_WALLET);
      await pgPool.query(CREATE_LEDGER);
      await pgPool.query(CREATE_LEDGER_USER_IDX);
      await pgPool.query(CREATE_LEDGER_REF_IDX);
      await pgPool.query(CREATE_RESERVE);
      await pgPool.query(CREATE_RESERVE_IDX);
      await pgPool.query(CREATE_TOPUP);
      await pgPool.query(CREATE_CUSTOMER);
      await pgPool.query(CREATE_WEBHOOK_EVENT);
      await pgPool.query(CREATE_CLAWBACK_REVIEW);
      await pgPool.query(CREATE_WALLET_NEGATIVE_IDX);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}
