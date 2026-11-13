import { pgTable, text, bigint, boolean, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// privacy_pass — one row per user who ever bought the Privacy Pass
// (docs/roadmap/engineering/private-encrypted-chats.md §11.1). The state
// (active / grace / lapsed) is DERIVED from these columns and the clock by the
// pure `passState` (lib/privacy/pass-state.ts); nothing here stores it. The
// money lives in wallet_ledger (source 'privacy_pass', one debit per period);
// this row is the entitlement the debit bought.
//
// Times are epoch ms (bigint, like user_crypto). The four `*_period_end`
// columns are email dedupe stamps: each holds the period_end the email was sent
// for, so "once per period" resets itself when a new period starts.

export const PASS_ENDED_REASONS = ["clawback", "admin"] as const;

export const privacyPass = pgTable(
  "privacy_pass",
  {
    userId: text("user_id").primaryKey().notNull(),
    periodStart: bigint("period_start", { mode: "number" }).notNull(),
    periodEnd: bigint("period_end", { mode: "number" }).notNull(),
    autoRenew: boolean("auto_renew").default(true).notNull(),
    /** What the CURRENT period cost, µUSD. */
    priceMicro: bigint("price_micro", { mode: "number" }).notNull(),
    endedAt: bigint("ended_at", { mode: "number" }),
    endedReason: text("ended_reason", { enum: PASS_ENDED_REASONS }),
    warnedPeriodEnd: bigint("warned_period_end", { mode: "number" }),
    graceStartedPeriodEnd: bigint("grace_started_period_end", { mode: "number" }),
    graceEndingPeriodEnd: bigint("grace_ending_period_end", { mode: "number" }),
    lapsedPeriodEnd: bigint("lapsed_period_end", { mode: "number" }),
    /** Last failed grace renewal attempt — bounds retries to one a day. */
    lastAttemptAt: bigint("last_attempt_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "privacy_pass_ended_reason_chk",
      sql.raw(`ended_reason IS NULL OR ended_reason IN (${PASS_ENDED_REASONS.map((v) => `'${v}'`).join(",")})`),
    ),
    // The sweep's "due" scan: renewing passes ordered by period_end, minus the
    // ones already told they lapsed (they never need another tick).
    index("privacy_pass_due_idx")
      .using("btree", table.periodEnd.asc().nullsLast())
      .where(sql`ended_at IS NULL AND auto_renew AND lapsed_period_end IS DISTINCT FROM period_end`),
  ],
);
