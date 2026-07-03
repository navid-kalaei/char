import { pgTable, index, uniqueIndex, check, uuid, text, integer, boolean, numeric, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// usage-log.ts — per-inference usage/cost ledger. The post-hoc ADD COLUMN
// retrofits in the lib are folded into this single definition.

export const usageEvent = pgTable(
  "usage_event",
  {
    id: uuid().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    // `enum` is TS-only metadata (column stays plain `text`, no migration diff).
    kind: text({ enum: ["chat", "summary", "extraction"] }).notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    chatId: text("chat_id"),
    messageId: text("message_id"),
    swipeId: integer("swipe_id"),
    characterId: text("character_id"),
    characterName: text("character_name"),
    promptTokens: integer("prompt_tokens").notNull(),
    completionTokens: integer("completion_tokens").notNull(),
    totalTokens: integer("total_tokens").notNull(),
    // Reasoning/thinking tokens (subset of completion_tokens) for thinking models,
    // when the provider reports them. Nullable: older rows + the estimate path.
    reasoningTokens: integer("reasoning_tokens"),
    tokenSource: text("token_source", { enum: ["provider", "estimated"] }).notNull(),
    ttftMs: integer("ttft_ms"),
    generationDurationMs: integer("generation_duration_ms"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull(),
    priceKnown: boolean("price_known").default(true).notNull(),
    // Idempotency key for windowed inferences that can be RE-processed (the
    // entity extractor, keyed `extraction:<chatId>:<total>`). NULL for ordinary
    // chat generations — each is a distinct billable event, never deduped. The
    // unique index below dedups only the non-NULL keys (Postgres treats NULLs as
    // distinct), so a re-run over the same window can't double-count in
    // usage_event / /admin/analytics the way the wallet debit already can't.
    dedupKey: text("dedup_key"),
  },
  (table) => [
    index("usage_event_created_idx").using(
      "btree",
      table.createdAt.desc().nullsFirst(),
    ),
    index("usage_event_user_created_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.createdAt.desc().nullsFirst(),
    ),
    // Dedup non-NULL keys only (NULLs stay distinct → chat rows never conflict).
    uniqueIndex("usage_event_dedup_key_uq").on(table.dedupKey),
    // DB-level enforcement of the closed sets (the columns' `enum` is TS-only).
    check("usage_event_kind_chk", sql`kind IN ('chat','summary','extraction')`),
    check("usage_event_token_source_chk", sql`token_source IN ('provider','estimated')`),
  ],
);
