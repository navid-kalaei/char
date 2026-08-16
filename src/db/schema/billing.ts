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
  integer,
  boolean,
  jsonb,
  timestamp,
  date,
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
    // Payload archive (provider-loss resilience): the signature-verified raw body
    // + best-effort parse, written BEFORE dispatch. All nullable — pre-archive
    // rows have none, and the retention prune NULLs bodies past
    // CHAR_WEBHOOK_ARCHIVE_RETENTION_DAYS while keeping the structured row.
    rawBody: text("raw_body"),
    payload: jsonb().$type<Record<string, unknown>>(),
    // Best-effort user attribution so account erasure can scrub PII-bearing rows.
    userId: text("user_id"),
    processedAt: timestamp("processed_at", { withTimezone: true, mode: "string" }),
    outcome: text(),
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

// ── Promotions (docs/roadmap/monetization/tier-subscription-planning.md §10/§13) ──
// Campaign = the rule (budget, window, config); code = the typeable key;
// redemption = the applied grant. All money moves through the wallet ledger with
// source='promo' (PROMO_SOURCE in lib/billing/margin-sql.ts) and
// ref_id = promo_redemption.id (grant) / 'expire:<id>' / 'clawback:<id>'.

const PROMO_CAMPAIGN_KINDS = ["redemption_code", "topup_bonus", "studio_first_free"] as const;
const PROMO_CAMPAIGN_STATUSES = ["draft", "active", "paused", "ended"] as const;

export const promoCampaign = pgTable(
  "promo_campaign",
  {
    id: text().primaryKey().notNull(), // newPublicId()
    name: text().notNull(),
    kind: text({ enum: PROMO_CAMPAIGN_KINDS }).notNull(),
    status: text({ enum: PROMO_CAMPAIGN_STATUSES }).default("draft").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "string" }),
    endsAt: timestamp("ends_at", { withTimezone: true, mode: "string" }),
    // Per-kind shape, zod-validated by lib/billing/promo/promo-config.ts on every
    // write AND read — never `as`-cast out of this column.
    config: jsonb().$type<Record<string, unknown>>().notNull(),
    // Hard total-liability cap. granted_micro is bumped in the SAME guarded
    // UPDATE that admits a grant (WHERE granted + amt <= budget), so the CHECK
    // below is a backstop, not the guard.
    budgetMicro: bigint("budget_micro", { mode: "number" }),
    grantedMicro: bigint("granted_micro", { mode: "number" }).default(0).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    check("promo_campaign_kind_chk", inList("kind", PROMO_CAMPAIGN_KINDS)),
    check("promo_campaign_status_chk", inList("status", PROMO_CAMPAIGN_STATUSES)),
    check("promo_campaign_config_obj", sql`jsonb_typeof(config) = 'object'::text`),
    check("promo_campaign_granted_nonneg", sql`granted_micro >= 0`),
    check(
      "promo_campaign_budget_chk",
      sql`(budget_micro IS NULL) OR (granted_micro <= budget_micro)`,
    ),
  ],
);

export const promoCode = pgTable(
  "promo_code",
  {
    id: text().primaryKey().notNull(), // newPublicId()
    campaignId: text("campaign_id").notNull(),
    // Stored NORMALIZED (promo-config normalizeCode) — the unique index is the
    // collision guard for generated codes (short-id convention: retry once).
    code: text().notNull(),
    maxRedemptions: integer("max_redemptions"),
    redeemedCount: integer("redeemed_count").default(0).notNull(),
    disabled: boolean().default(false).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    unique("promo_code_code_key").on(table.code),
    index("promo_code_campaign_idx").using("btree", table.campaignId.asc().nullsLast()),
    check(
      "promo_code_redeemed_chk",
      sql`(max_redemptions IS NULL) OR (redeemed_count <= max_redemptions)`,
    ),
  ],
);

export const promoRedemption = pgTable(
  "promo_redemption",
  {
    id: uuid().primaryKey().notNull(),
    campaignId: text("campaign_id").notNull(),
    codeId: text("code_id"), // null for topup bonuses
    userId: text("user_id").notNull(),
    // SNAPSHOT of the grant at redemption time — the ledger credit and every
    // sweep read this, never the (mutable) campaign config.
    amountMicro: bigint("amount_micro", { mode: "number" }).notNull(),
    // Expiring-grant accounting: debits decrement this FIFO (soonest expiry
    // first) inside applyLedger; the expiry sweep claws back what remains.
    remainingMicro: bigint("remaining_micro", { mode: "number" }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
    // userId for code redemptions (once per user per campaign);
    // 'topup:<provider>:<topupKey>' for bonuses (supports every-topup mode).
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    unique("promo_redemption_campaign_dedupe_key").on(table.campaignId, table.dedupeKey),
    // FIFO decrement + expiry sweep both scan by user/expiry.
    index("promo_redemption_user_expiry_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.expiresAt.asc().nullsLast(),
    ),
    index("promo_redemption_created_idx").using("btree", table.createdAt.asc().nullsLast()),
    check("promo_redemption_remaining_chk", sql`(remaining_micro >= 0) AND (remaining_micro <= amount_micro)`),
  ],
);

// Append-only change log for money-granting admin mutations (create/update/
// status/codes/disable). Written by lib/billing/promo/promo-admin.ts only.
export const promoAudit = pgTable("promo_audit", {
  id: uuid().primaryKey().notNull(),
  campaignId: text("campaign_id").notNull(),
  actor: text().notNull(),
  action: text().notNull(),
  detail: jsonb().$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
});

// Daily provider-side object mirror (provider-loss resilience): a windowed
// re-pull of charges/sessions/refunds/disputes/payouts (Stripe) and payments
// (NOWPayments), upserted by external id. Deliberately NO customer objects —
// payment_customer already holds the mapping and customers are pure PII.
export const providerSnapshot = pgTable(
  "provider_snapshot",
  {
    provider: text().notNull(),
    kind: text().notNull(),
    externalId: text("external_id").notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    // Best-effort attribution (e.g. Stripe metadata.userId) so account erasure
    // can scrub a user's rows.
    userId: text("user_id"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.provider, table.kind, table.externalId],
      name: "provider_snapshot_pkey",
    }),
  ],
);

// Backend cost history (margin-integrity-plan.md P6): what a backend actually
// cost, day by day. Written from the daily margin sweep's EXISTING OpenRouter
// /models fetch (src/lib/billing/margin-watch.ts) — no new fetch, no new
// scheduler. It answers a DIAGNOSTIC question ("creep or jump?") that we
// previously answered by archaeology: price-drift.md §1 was reconstructed by
// back-solving from a comment in creator-schema.ts.
//
// Only the models OUR catalog references are recorded — ~10 rows a day, not the
// ~400 OpenRouter lists. Pruned at a year on the same loop.
//
// NOT user-keyed: nothing here references a user, so account erasure and
// scripts/lib/test-cleanup.mjs are untouched by design.
export const providerPriceHistory = pgTable(
  "provider_price_history",
  {
    // A DATE, not a timestamp: "one row per model per day" is then the primary
    // key rather than an app-side dedup that a retry could get wrong.
    observedAt: date("observed_at").notNull(),
    /** The BACKEND model id as the provider names it (e.g. "z-ai/glm-5.2") —
     *  not our branded catalog id, which is what actually moves in price. */
    modelId: text("model_id").notNull(),
    // µUSD per 1M tokens. The unit is in the NAME on purpose: the plan wrote
    // these as `input_per_m`, and a bare per-million column is exactly the kind
    // of "dollars or micro?" ambiguity that produces a 1,000,000× bug.
    inputPerMMicro: bigint("input_per_m_micro", { mode: "number" }).notNull(),
    outputPerMMicro: bigint("output_per_m_micro", { mode: "number" }).notNull(),
  },
  (table) => [
    // (day, model) — leading date so the yearly prune is a range scan on the PK
    // and needs no second index at this size.
    primaryKey({
      columns: [table.observedAt, table.modelId],
      name: "provider_price_history_pkey",
    }),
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
