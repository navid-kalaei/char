import {
  pgTable,
  index,
  uniqueIndex,
  unique,
  primaryKey,
  check,
  uuid,
  text,
  bigint,
  jsonb,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Billing domain — wallet + ledger + reserves + payments + webhook idempotency.
// Raw-SQL features preserved in the query layer: FOR UPDATE row lock, partial-
// arbiter ON CONFLICT, the partial indexes below.

export const wallet = pgTable(
  "wallet",
  {
    userId: text("user_id").primaryKey().notNull(),
    balanceMicro: bigint("balance_micro", { mode: "number" }).default(0).notNull(),
    currency: text().default("USD").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    // Partial index — overdrawn wallets only.
    index("wallet_negative_idx")
      .using("btree", table.balanceMicro.asc().nullsLast())
      .where(sql`(balance_micro < 0)`),
  ],
);

// The closed sets for the two enum-ish billing columns. ONE list each, feeding
// BOTH the drizzle `enum` (TS-only metadata) and the DB CHECK below, so they
// cannot drift; `LedgerKind` in lib/billing/wallet.ts derives from the column.
// `sql.raw` (not `${}`) is deliberate: an interpolated param would serialize as
// a placeholder and change the constraint's stored SQL text — this renders the
// exact same literal list the migration created.
const LEDGER_KINDS = ["credit", "debit", "refund", "chargeback", "adjustment"] as const;
const RESERVE_STATUSES = ["held", "expired", "settled", "released"] as const;

const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(",")})`);

export const walletLedger = pgTable(
  "wallet_ledger",
  {
    id: uuid().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    // Closed set — `enum` is TS-only metadata (the column stays plain `text`, so
    // drizzle-kit emits no migration); gives the query builder the union type.
    kind: text({ enum: LEDGER_KINDS }).notNull(),
    amountMicro: bigint("amount_micro", { mode: "number" }).notNull(),
    balanceAfterMicro: bigint("balance_after_micro", { mode: "number" }).notNull(),
    source: text(),
    refId: text("ref_id"),
    meta: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    // Partial UNIQUE — idempotency on (source, ref_id) when ref_id is set.
    uniqueIndex("wallet_ledger_source_ref_idx")
      .using(
        "btree",
        table.source.asc().nullsLast(),
        table.refId.asc().nullsLast(),
      )
      .where(sql`(ref_id IS NOT NULL)`),
    index("wallet_ledger_user_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.createdAt.desc().nullsFirst(),
    ),
    // Unqualified column names — matches the DB-stored expression byte-for-byte.
    check("wallet_ledger_meta_obj", sql`(meta IS NULL) OR (jsonb_typeof(meta) = 'object'::text)`),
    // DB-level enforcement of the closed set (the column's `enum` is TS-only) —
    // same LEDGER_KINDS list the column uses.
    check("wallet_ledger_kind_chk", inList("kind", LEDGER_KINDS)),
  ],
);

export const walletReserve = pgTable(
  "wallet_reserve",
  {
    id: uuid().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    amountMicro: bigint("amount_micro", { mode: "number" }).notNull(),
    model: text(),
    chatId: text("chat_id"),
    status: text({ enum: RESERVE_STATUSES }).default("held").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true, mode: "string" }),
    // The durable settle anchor (Priority 4 reconciliation). The metered actual
    // charge + its ledger meta are written here in ONE awaited update BEFORE the
    // fire-and-forget settleTurn, so if that debit never lands (post-stream DB
    // hiccup, process restart) the sweep can finish the turn EXACTLY from these.
    // Null until the turn is metered (errored/no-output turns stay null → released).
    actualCostMicro: bigint("actual_cost_micro", { mode: "number" }),
    settleMeta: jsonb("settle_meta").$type<Record<string, unknown>>(),
  },
  (table) => [
    index("wallet_reserve_held_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    // Global sweep scan — every reserve never debited, oldest first. Partial so
    // the index only carries the (small, transient) set of un-settled holds.
    index("wallet_reserve_unsettled_idx")
      .using("btree", table.status.asc().nullsLast(), table.createdAt.asc().nullsLast())
      .where(sql`(settled_at IS NULL)`),
    // DB-level enforcement of the closed set (the column's `enum` is TS-only).
    check("wallet_reserve_status_chk", inList("status", RESERVE_STATUSES)),
  ],
);

export const paymentTopup = pgTable(
  "payment_topup",
  {
    id: uuid().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    provider: text().notNull(),
    providerRef: text("provider_ref").notNull(),
    amountMicro: bigint("amount_micro", { mode: "number" }).notNull(),
    status: text().default("created").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    unique("payment_topup_provider_provider_ref_key").on(table.provider, table.providerRef),
  ],
);

export const paymentCustomer = pgTable(
  "payment_customer",
  {
    userId: text("user_id").notNull(),
    provider: text().notNull(),
    customerRef: text("customer_ref").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.userId], name: "payment_customer_pkey" }),
  ],
);

export const webhookEvent = pgTable(
  "webhook_event",
  {
    provider: text().notNull(),
    eventId: text("event_id").notNull(),
    type: text().notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.provider], name: "webhook_event_pkey" }),
  ],
);

export const clawbackReview = pgTable(
  "clawback_review",
  {
    source: text().notNull(),
    refId: text("ref_id").notNull(),
    reviewedBy: text("reviewed_by").notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    note: text(),
  },
  (table) => [
    primaryKey({ columns: [table.refId, table.source], name: "clawback_review_pkey" }),
  ],
);

// lib/rate-limit.ts — fixed-window limiter. Heap table, no PK; NOT yet
// present in the dev DB (no rate-limit hit recorded), so absent from introspect.
export const chatRateHit = pgTable(
  "chat_rate_hit",
  {
    // The BUCKET this hit counts against ("chat", "chat_import", "chat_export", …).
    // Without it every limited action would share one budget — importing a chat
    // would eat the user's message allowance. Defaults to 'chat' so the rows that
    // existed before this column keep counting as chat turns, unchanged.
    bucket: text().default("chat").notNull(),
    // The SUBJECT being limited. A user id for a per-user bucket; a hashed client
    // IP (never the raw IP — it's PII) for a per-IP one. The column name predates
    // per-IP limiting; `bucket` is what disambiguates.
    userId: text("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    index("chat_rate_hit_bucket_user_created_idx").using(
      "btree",
      table.bucket.asc().nullsLast(),
      table.userId.asc().nullsLast(),
      table.createdAt.desc().nullsFirst(),
    ),
  ],
);
