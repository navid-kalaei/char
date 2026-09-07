import { pgTable, index, uniqueIndex, check, uuid, text, integer, boolean, numeric, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// usage-log.ts — per-inference usage/cost ledger. The post-hoc ADD COLUMN
// retrofits in the lib are folded into this single definition.

// ONE list per enum-ish column, feeding BOTH the drizzle `enum` (TS-only
// metadata) and the DB CHECK below so they cannot drift. `sql.raw` (not `${}`)
// is deliberate: an interpolated param would serialize as a placeholder and
// change the constraint's stored SQL text — this renders the identical literal
// list the migration created. (lib/billing/usage-log.ts's UsageEvent derives
// its union from this column, so editing this list is the whole change.)
// "task" = wand/prompt tasks (task-executor); "screen" = the platform-paid
// image/publish content screens — added 2026-08-05 (spend-tracking G1/G3) so
// EVERY managed inference lands in this log, not only the chat pipeline.
const USAGE_KINDS = ["chat", "summary", "extraction", "task", "screen"] as const;
const TOKEN_SOURCES = ["provider", "estimated"] as const;

const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(",")})`);

export const usageEvent = pgTable(
  "usage_event",
  {
    id: uuid().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    // `enum` is TS-only metadata (column stays plain `text`, no migration diff).
    kind: text({ enum: USAGE_KINDS }).notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    // Per-serve attribution (task→model→route, closes doc item C2): WHICH task
    // ran, WHICH real upstream model answered, and through WHICH catalog
    // credential. `model` above is the branded/billing identity; these three say
    // what actually served — without them a failover serve is indistinguishable
    // from a primary serve and per-task margin can't be grouped. All nullable
    // (older rows; BYOK rows have no credential).
    task: text(),
    servedModel: text("served_model"),
    servedCredential: text("served_credential"),
    chatId: text("chat_id"),
    messageId: text("message_id"),
    swipeId: integer("swipe_id"),
    characterId: text("character_id"),
    /**
     * The PINNED SNAPSHOT the turn composed against (`chat.character_id`).
     *
     * Separate from `character_id` because they answer different questions and
     * one column cannot do both. `character_id` is the LINEAGE — the user's
     * identity for the character, which is what the usage page's name map and
     * the `?character=<ref>` filter resolve against. `card_id` is the shared,
     * content-addressed snapshot, and it is the only key that fans a public
     * character's usage in across everyone who chats it: a cloner gets their
     * own lineage over the SAME card, so a lineage-keyed join would count only
     * the publisher's own chats (see lib/discover/discover-usage.ts).
     *
     * Nullable: non-chat kinds (and older rows) have no pinned snapshot.
     */
    cardId: text("card_id"),
    characterName: text("character_name"),
    promptTokens: integer("prompt_tokens").notNull(),
    completionTokens: integer("completion_tokens").notNull(),
    totalTokens: integer("total_tokens").notNull(),
    // Reasoning/thinking tokens (subset of completion_tokens) for thinking models,
    // when the provider reports them. Nullable: older rows + the estimate path.
    reasoningTokens: integer("reasoning_tokens"),
    // Prompt tokens served from the provider's prefix cache (subset of
    // prompt_tokens) — audit C1's hit-rate metric. Nullable: older rows + the
    // estimate path; 0 = provider reported and nothing was cached.
    cachedTokens: integer("cached_tokens"),
    tokenSource: text("token_source", { enum: TOKEN_SOURCES }).notNull(),
    ttftMs: integer("ttft_ms"),
    generationDurationMs: integer("generation_duration_ms"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull(),
    priceKnown: boolean("price_known").default(true).notNull(),
    // Row-level billing fact: TRUE when this run was user-initiated spend (wallet-
    // metered or the user's own BYOK key), FALSE for platform-paid internal runs
    // (screens, opener, build stages, playground, probes). REQUIRED at the writer
    // (usage-log.ts UsageEvent) so every producer declares it — the user activity
    // log filters on this, never on a task-name list. Rows predating the column
    // default FALSE (accepted data loss, no backfill — decision 2026-08-25).
    metered: boolean().default(false).notNull(),
    // Idempotency key for windowed inferences that can be RE-processed (the
    // entity extractor, keyed `extraction:<chatId>[:b<epoch>]:<total>`). NULL for ordinary
    // chat generations — each is a distinct billable event, never deduped. The
    // unique index below dedups only the non-NULL keys (Postgres treats NULLs as
    // distinct), so a re-run over the same window can't double-count in
    // usage_event / /admin/analytics the way the wallet debit already can't.
    dedupKey: text("dedup_key"),
    // Per-HOST attribution + outcome (2026-09-06, host-health sweep). `served_model`
    // says which catalog backend answered; this says which of the ~20 OpenRouter
    // hosts behind it did — the only record of a pin quietly falling back, and
    // the axis the nightly sweep quarantines on. `finish_reason` and `attempts`
    // (2 = the empty-stream retry ran) used to live on Langfuse traces only; an
    // EMPTY chat turn now also writes a row (metered=false, cost 0, completion 0)
    // so a host that goes quiet is blamed in Postgres, not just in a trace. All
    // nullable: older rows, BYOK, and non-OpenRouter sources name no host.
    servedHost: text("served_host"),
    finishReason: text("finish_reason"),
    attempts: integer(),
    // WHY a billed call produced nothing (2026-09-07). NULL = it delivered.
    //
    // Without this a failed generation is invisible to SQL: it is billed like
    // any other, and `finish_reason` reads `stop` because the model finished
    // normally — we just could not get a usable object out of it. The only
    // record of the reason was the Langfuse trace, and `CHAR_PROMPT_PLATFORM`
    // is `fake` in staging AND production, so in the environments that matter
    // there was no record at all. A week of creator-build blueprint failures
    // was undiagnosable for exactly that reason.
    //
    // Short CODE, optionally `:<field>` — `no_object` (the provider returned
    // nothing) vs `schema:visual.build` (it returned good JSON and OUR contract
    // refused it). That split is the whole diagnosis: the first is the model's
    // problem, the second is ours, and they need opposite fixes.
    failureCode: text("failure_code"),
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
    check("usage_event_kind_chk", inList("kind", USAGE_KINDS)),
    check("usage_event_token_source_chk", inList("token_source", TOKEN_SOURCES)),
  ],
);
