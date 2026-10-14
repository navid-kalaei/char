// Usage & audit log: one row per LLM inference call (chat generation and
// summariser). This is observability, NOT billing enforcement — capture is
// strictly best-effort. recordUsage NEVER throws; a failure only logs, so it
// can't break or slow the streaming response it's attached to.
//
// Rows live in Postgres (the same pool Better Auth uses) rather than per-user
// JSON: userId is guaranteed correct there, it's queryable for the admin
// cross-user view, and it supports date-range filtering + pagination. There's
// no migration framework in this app, so the table is created lazily and
// idempotently on first write (CREATE TABLE/INDEX IF NOT EXISTS), mirroring the
// raw-pgPool pattern in lib/auth/auth.ts.

import { randomUUID } from "crypto";
import { and, asc, eq, isNotNull, sql, type SQL, gt } from "drizzle-orm";
import { db, usageEvent } from "@/db/index";
import { quoteBaseCostMicro, MICRO_PER_USD, type CatalogPrice } from "@/lib/billing/usage-pricing";
import { MANAGED_SOURCE } from "@/lib/connection/providers";
import { asStr, asStrOrNull, asNum, asNumOrNull, asBool, asIso } from "@/db/coerce";
import { USAGE_PAGE_SIZE, type UsageRow as UsageRowDTO, type UsageResult as UsageResultDTO } from "@/lib/validators";
// `user` is Better-Auth-owned (excluded from the schema barrel) but still has a
// typed handle here for the query builder.
import { user } from "@/db/schema/auth";
import { reportError } from "@/lib/report-error";

/** Ceiling on `failure_code` — a code plus a field path, never a provider
 *  message. Long enough for `schema:visual.identity.pronouns`, short enough
 *  that nothing narrative can be smuggled into the usage log. */
const FAILURE_CODE_MAX = 120;

/** The `usage_event.kind` value for a live chat turn. The Discover rankings and
 * the admin analytics interpolate this into their raw SQL (as a bound parameter)
 * — single-sourced here, next to the union, so a rename of the union member
 * can't silently empty those queries. */
export const USAGE_KIND_CHAT = "chat" satisfies UsageEvent["kind"];

export interface UsageEvent {
  userId: string;
  /** Which inference produced this row — derived from the column (db/schema/
   * usage.ts owns the ONE list, which also feeds the DB CHECK); adding a kind
   * there is the whole type change here. */
  kind: (typeof usageEvent.$inferSelect)["kind"];
  /** ST chat_completion_source id (see lib/providers). */
  provider: string;
  model: string;
  /** Per-serve attribution (task→model→route): the LLM task that ran (null for
   * chat/summary), the REAL upstream model that answered (vs `model`, the
   * branded/billing identity), and the catalog credential it went through
   * (null on BYOK — the user's own key is never named here). */
  task?: string | null;
  servedModel?: string | null;
  servedCredential?: string | null;
  /** Per-HOST attribution + outcome (2026-09-06): which OpenRouter host served
   * (usage.provider), the stop reason, and the attempt count (2 = the
   * empty-stream retry ran). The host-health sweep quarantines on these. Null
   * when the source names no host / the path has no stop reason. */
  servedHost?: string | null;
  finishReason?: string | null;
  attempts?: number | null;
  /** WHY this billed call produced nothing — NULL when it delivered. A short
   *  code, optionally `:<field>`: `no_object` (provider returned nothing) vs
   *  `schema:visual.build` (good JSON, OUR contract refused it). `finish_reason`
   *  cannot carry this: a miss finishes `stop`, exactly like a success. */
  failureCode?: string | null;
  chatId?: string | null;
  /** The exact message this generation produced (ChatMessage.id), so the export
   * can attach per-message token/latency metrics. Null for the summariser and
   * for messages created before message-ids shipped. */
  messageId?: string | null;
  /** Which swipe slot of `messageId` this generation filled. 0 for a fresh
   * reply, N for the Nth regeneration/swipe. Null when not a chat generation. */
  swipeId?: number | null;
  characterId?: string | null;
  /** The pinned snapshot the turn composed against — the fan-in key for public
   *  character rankings (see db/schema/usage.ts). Null for non-chat kinds. */
  cardId?: string | null;
  /** Character display name, denormalized at write time so cross-user character
   * analytics group by a stable, readable key (characters are per-user copies,
   * so character_id alone splits the same character across users). */
  characterName?: string | null;
  promptTokens: number;
  completionTokens: number;
  /** Reasoning/thinking tokens — the subset of completionTokens a thinking model
   * spent reasoning (billed at the output rate). Null on the estimate path or
   * when the provider doesn't report it. */
  reasoningTokens?: number | null;
  /** Prompt tokens served from the provider's prefix cache — the subset of
   * promptTokens billed at the cached-input rate (audit C1's hit-rate metric).
   * Null on the estimate path. */
  cachedTokens?: number | null;
  /** Whether the counts came from the provider or our tokenizer estimate. */
  tokenSource: "provider" | "estimated";
  /** Server-observed time-to-first-token: ms from the start of reading the
   * upstream body to the first content delta. Null if nothing streamed. */
  ttftMs?: number | null;
  /** Server-observed total generation wall time in ms (start of body read to
   * stream end). Null if not measured. */
  generationDurationMs?: number | null;
  /** USD, computed at write time (see lib/usage-pricing). */
  costUsd: number;
  /** False when the model wasn't in the price table (UNKNOWN fallback). */
  priceKnown: boolean;
  /** REQUIRED billing fact: TRUE when this run was user-initiated spend — a
   * wallet-metered managed run OR the user's own BYOK key (their money either
   * way). FALSE for platform-paid internal runs (screens, opener, build
   * stages, playground, probes). The user activity log shows only metered
   * rows; forcing the declaration here (not defaulting it) is what keeps a new
   * producer from silently mis-shelving its rows. */
  metered: boolean;
  /** Idempotency key for RE-processable windowed inferences (the extractor passes
   * `extraction:<chatId>[:b<epoch>]:<total>` — the same key its wallet debit dedups on). When
   * set, a second insert with the same key is a no-op, so a re-run over the same
   * window can't double-count in usage_event / /admin/analytics. Omit/null for
   * ordinary chat generations (every one is a distinct billable event). */
  dedupKey?: string | null;
}

// Shape lives with the schema the client parses this same payload with
// (lib/validators.ts) — the two used to be maintained separately and had already
// drifted: the schema was missing messageId/swipeId/characterName/ttftMs/
// generationDurationMs, so zod silently stripped five fields the server sends.
type UsageRow = UsageRowDTO;

/**
 * Record one inference. Fire-and-forget: best-effort, swallows every error.
 * Call as `void recordUsage(...)` — never await it on a hot/stream path.
 */
export async function recordUsage(e: UsageEvent): Promise<void> {
  try {
    const prompt = Math.max(0, Math.round(e.promptTokens));
    const completion = Math.max(0, Math.round(e.completionTokens));
    const total = prompt + completion;
    const inserted = await db
      .insert(usageEvent)
      .values({
        id: randomUUID(),
        userId: e.userId,
        kind: e.kind,
        provider: e.provider,
        model: e.model,
        task: e.task ?? null,
        servedModel: e.servedModel ?? null,
        servedCredential: e.servedCredential ?? null,
        chatId: e.chatId ?? null,
        messageId: e.messageId ?? null,
        swipeId: e.swipeId ?? null,
        characterId: e.characterId ?? null,
        cardId: e.cardId ?? null,
        characterName: e.characterName ?? null,
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: total,
        reasoningTokens: e.reasoningTokens != null ? Math.max(0, Math.round(e.reasoningTokens)) : null,
        cachedTokens: e.cachedTokens != null ? Math.max(0, Math.round(e.cachedTokens)) : null,
        tokenSource: e.tokenSource,
        ttftMs: e.ttftMs ?? null,
        generationDurationMs: e.generationDurationMs ?? null,
        // numeric column → string in Drizzle.
        costUsd: String(e.costUsd),
        priceKnown: e.priceKnown,
        metered: e.metered,
        dedupKey: e.dedupKey ?? null,
        servedHost: e.servedHost ?? null,
        finishReason: e.finishReason ?? null,
        attempts: e.attempts != null ? Math.max(0, Math.round(e.attempts)) : null,
        // Bounded here, not at the call sites: this is a CODE plus at most a
        // field path, never a provider message (which could carry a key).
        failureCode: e.failureCode ? e.failureCode.slice(0, FAILURE_CODE_MAX) : null,
      })
      // A re-processed window (same dedupKey) is a no-op — matches the wallet
      // debit's (source, refId) idempotency so the usage log can't double-count.
      // Chat rows pass a NULL key and never conflict.
      .onConflictDoNothing({ target: usageEvent.dedupKey })
      .returning({ id: usageEvent.id });
    // Deduped: the row already existed, so the denormalized user totals were
    // already incremented for it — don't add them a second time.
    if (inserted.length === 0) return;
    // A platform-paid or EMPTY row (metered=false — screens, probes, a turn that
    // produced nothing) is not the user's spend and must not move the lifetime
    // token counters the admin list sorts by.
    if (!e.metered) return;
    // Keep the denormalized lifetime totals on the user row fresh (admin list
    // reads/sorts these as columns). Incremental += — no recompute. Separate,
    // still best-effort: a missing user row or column just no-ops/logs, and the
    // usage_event INSERT above already persisted, so the backfill script can
    // always reconcile. "sent" = prompt/input, "received" = completion/output.
    await db
      .update(user)
      .set({
        tokensSent: sql`${user.tokensSent} + ${prompt}`,
        tokensReceived: sql`${user.tokensReceived} + ${completion}`,
      })
      .where(eq(user.id, e.userId));
  } catch (err) {
    // Swallowed on purpose (a turn never fails over its accounting row) but
    // never SILENT: a lost row is a lost charge basis and a hole in every rate
    // read off this table, so it reports like any other failure.
    console.warn("[usage-log] recordUsage failed (swallowed):", err);
    reportError("usage-log/record", err, { kind: e.kind, task: e.task ?? null, model: e.model });
  }
}

/**
 * Record one platform-paid call that never touches the user's wallet —
 * screens (image_screen / publish_screen) and the studio opener hook
 * (studio_opener), spend-tracking G1. This row is the ONLY trace their
 * provider burn leaves. cost_usd keeps the usage-log semantic
 * (payments-billing.md): the provider's own reported cost when present, else
 * the model's declared backend cost / estimate table. Fire-and-forget wrapper
 * over recordUsage (never throws) — safe inside fail-closed/fail-silent paths.
 */
export function recordInternalTaskUsage(args: {
  userId: string;
  /** usage_event.kind — "screen" for image_screen/publish_screen, "task" for
   *  everything else platform-paid and task-shaped (e.g. studio_opener). This
   *  is unrelated to whether the CALL is metered — every caller of this
   *  function is platform-paid by construction. */
  kind: "screen" | "task";
  /** Branded model id (the active prompt's pin). */
  model: string;
  /** The served backend's model id + declared cost, for the COGS fallback. */
  realModel: string;
  /** The LLM task this call executed (usage_event.task attribution). */
  task?: string | null;
  /** Catalog credential the call went through (usage_event.served_credential). */
  credential?: string | null;
  backendCost?: CatalogPrice | null;
  promptTokens: number;
  completionTokens: number;
  hasProviderUsage: boolean;
  costUsd: number | null;
  /** Wall-clock call time from the structured-generate result — without it,
   *  task rows have NULL generation_duration_ms and per-stage latency (e.g.
   *  "how slow is the voice model, p95?") is unanswerable from usage_event. */
  durationMs?: number | null;
  /** The backend host that actually served, and how the completion ended.
   *  WITHOUT these the whole creator pipeline is invisible to
   *  `host-health-watch`, whose empty-completion sweep filters
   *  `served_host IS NOT NULL` — so the one metric that would have caught a host
   *  returning empties on adult content was blind to the surface where it
   *  happened. `structuredGenerateWithModel` returns both; every caller should
   *  pass them through. */
  servedHost?: string | null;
  finishReason?: string | null;
  /** Which link of the task's model chain this call was (1 = the pin). Turns
   *  "how often does this stage escalate, and to what" into a GROUP BY. */
  attempts?: number | null;
  /** WHY the call produced nothing — NULL when it delivered. A billed call that
   *  returned no usable object is otherwise indistinguishable from a success in
   *  this table: it finishes `stop` and costs the same. See the column comment
   *  in db/schema/usage.ts. */
  failureCode?: string | null;
}): { costMicro: number; costKnown: boolean } {
  const base = quoteBaseCostMicro({
    providerCostUsd: args.costUsd,
    backendCost: args.backendCost ?? null,
    realModel: args.realModel,
    promptTokens: args.promptTokens,
    completionTokens: args.completionTokens,
  });
  void recordUsage({
    userId: args.userId,
    // Platform-paid by construction — never the user's spend.
    metered: false,
    kind: args.kind,
    provider: MANAGED_SOURCE,
    model: args.model,
    task: args.task ?? null,
    servedModel: args.realModel,
    servedCredential: args.credential ?? null,
    promptTokens: args.promptTokens,
    completionTokens: args.completionTokens,
    tokenSource: args.hasProviderUsage ? "provider" : "estimated",
    costUsd: args.costUsd ?? base.costMicro / MICRO_PER_USD,
    priceKnown: base.priceKnown,
    generationDurationMs: args.durationMs ?? null,
    servedHost: args.servedHost ?? null,
    finishReason: args.finishReason ?? null,
    attempts: args.attempts ?? null,
    failureCode: args.failureCode ?? null,
  });
  // The COGS this row carries, for a caller that folds it into a user debit's
  // `baseCostMicro` (the image screen rides the image settle, deliver.ts) —
  // the SAME resolution the row stores, so ledger and usage_event never drift.
  return { costMicro: base.costMicro, costKnown: base.priceKnown };
}

export interface UsageQuery {
  /** When set, scope strictly to this user. The user route ALWAYS sets it from
   * the session; the admin route sets it only when filtering by a user. */
  userId?: string;
  /** Include platform-paid internal rows (screens, flat-settled task stages,
   * playground/probe runs). Default FALSE: those rows land under the user's id
   * with a non-zero COGS cost_usd the user was never charged, so the user
   * activity log must hide them (phantom charges). The admin route passes true. */
  includeInternal?: boolean;
  /** Inclusive lower bound (ISO date/datetime string). */
  from?: string;
  /** Exclusive upper bound (ISO date/datetime string). */
  to?: string;
  provider?: string;
  /** Exact model match. */
  model?: string;
  /** Exact character id match. */
  /** Humane SHORT ref, resolved to the uuid column in the WHERE below. */
  characterRef?: string;
  /** Exact chat id match. */
  /** Humane SHORT ref (see `characterRef`). */
  chatRef?: string;
  /** Free-text — ILIKE across model / provider / character_id / chat_id. */
  q?: string;
  limit?: number;
  offset?: number;
}

export type UsageResult = UsageResultDTO;

const MAX_PAGE_SIZE = 200;

function rowFrom(r: Record<string, unknown>): UsageRow {
  return {
    id: asStr(r.id),
    userId: asStr(r.user_id),
    createdAt: asIso(r.created_at),
    kind: asStr(r.kind),
    provider: asStr(r.provider),
    model: asStr(r.model),
    chatId: asStrOrNull(r.chat_id),
    messageId: asStrOrNull(r.message_id),
    swipeId: asNumOrNull(r.swipe_id),
    characterId: asStrOrNull(r.character_id),
    characterName: asStrOrNull(r.character_name),
    promptTokens: asNum(r.prompt_tokens),
    completionTokens: asNum(r.completion_tokens),
    totalTokens: asNum(r.total_tokens),
    tokenSource: asStr(r.token_source),
    ttftMs: asNumOrNull(r.ttft_ms),
    generationDurationMs: asNumOrNull(r.generation_duration_ms),
    costUsd: asNum(r.cost_usd),
    priceKnown: asBool(r.price_known),
    task: asStrOrNull(r.task),
    servedModel: asStrOrNull(r.served_model),
    servedCredential: asStrOrNull(r.served_credential),
    servedHost: asStrOrNull(r.served_host),
    finishReason: asStrOrNull(r.finish_reason),
    attempts: asNumOrNull(r.attempts),
    failureCode: asStrOrNull(r.failure_code),
  };
}

/**
 * One chat-generation usage row, flattened for the admin export. Carries exactly
 * the fields the export needs to roll up per-chat model segments and per-message
 * generation metrics — nothing billing-specific. `kind='chat'` only, so the
 * summariser never appears as a model switch or a phantom generation.
 */
export interface ChatUsageRow {
  chatId: string;
  messageId: string | null;
  swipeId: number | null;
  model: string;
  provider: string;
  atMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokenSource: string;
  ttftMs: number | null;
  generationDurationMs: number | null;
}

/**
 * Every chat-generation usage row for one user, oldest-first. The export groups
 * these into per-chat model segments and per-message generations (see
 * chat-export.ts). Read-only; the caller (admin export) is responsible for the
 * userId being the intended target.
 */
export async function chatUsageRowsForUser(userId: string): Promise<ChatUsageRow[]> {
  const rows = await db
    .select({
      chatId: usageEvent.chatId,
      messageId: usageEvent.messageId,
      swipeId: usageEvent.swipeId,
      model: usageEvent.model,
      provider: usageEvent.provider,
      atMs: sql<number>`extract(epoch FROM ${usageEvent.createdAt}) * 1000`,
      promptTokens: usageEvent.promptTokens,
      completionTokens: usageEvent.completionTokens,
      totalTokens: usageEvent.totalTokens,
      tokenSource: usageEvent.tokenSource,
      ttftMs: usageEvent.ttftMs,
      generationDurationMs: usageEvent.generationDurationMs,
    })
    .from(usageEvent)
    .where(
      and(
        eq(usageEvent.userId, userId),
        eq(usageEvent.kind, USAGE_KIND_CHAT),
        // Empty turns (completion 0, recorded for the host-health sweep) would
        // read as phantom generations in the export.
        gt(usageEvent.completionTokens, 0),
        isNotNull(usageEvent.chatId),
        isNotNull(usageEvent.model)
      )
    )
    .orderBy(asc(usageEvent.createdAt));
  return rows.map((r) => ({
    chatId: r.chatId ?? "", // non-null by the WHERE filter above
    messageId: r.messageId,
    swipeId: r.swipeId,
    model: r.model,
    provider: r.provider,
    atMs: Number(r.atMs),
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    totalTokens: r.totalTokens,
    tokenSource: r.tokenSource,
    ttftMs: r.ttftMs,
    generationDurationMs: r.generationDurationMs,
  }));
}

/**
 * Filtered, paginated usage query shared by the user and admin routes. All
 * inputs go through bound `sql` parameters — no string interpolation into SQL.
 * The caller is responsible for the isolation guard: the user route MUST pass
 * its session userId; the admin route passes one only when filtering.
 */
export async function queryUsage(query: UsageQuery): Promise<UsageResult> {

  const conds: SQL[] = [];
  if (query.userId) conds.push(sql`user_id = ${query.userId}`);
  if (!query.includeInternal) {
    // User mode: only rows that were the user's own spend (row-level `metered`
    // fact, declared by every producer). Platform-paid internal rows land
    // under the user's id with a non-zero COGS cost_usd the user was never
    // charged — showing them reads as phantom charges. Rows predating the
    // column are FALSE (accepted data loss, no backfill).
    conds.push(sql`metered = true`);
  }
  if (query.from) conds.push(sql`created_at >= ${query.from}`);
  if (query.to) conds.push(sql`created_at < ${query.to}`);
  if (query.provider) conds.push(sql`provider = ${query.provider}`);
  if (query.model) conds.push(sql`model = ${query.model}`);
  // §10 A2: `?character=`/`?chat=` carry the HUMANE SHORT refs (the ids a page
  // URL shows), while these columns hold the internal uuids — so each ref is
  // resolved by a scalar subquery against its table's unique short_id index. No
  // ownership scope is needed here: `user_id = $userId` above already fences the
  // user route, and the admin route is deliberately cross-user.
  if (query.characterRef) {
    conds.push(sql`character_id = (SELECT id FROM character_lineage WHERE short_id = ${query.characterRef})`);
  }
  if (query.chatRef) {
    conds.push(sql`chat_id = (SELECT id FROM chat WHERE short_id = ${query.chatRef})`);
  }
  if (query.q && query.q.trim()) {
    const needle = `%${query.q.trim()}%`;
    conds.push(
      sql`(model ILIKE ${needle} OR provider ILIKE ${needle} OR character_id ILIKE ${needle} OR chat_id ILIKE ${needle})`
    );
  }

  const whereSql = conds.length ? sql` WHERE ${sql.join(conds, sql` AND `)}` : sql``;

  const totalsRes = await db.execute<{
    requests: string;
    tokens: string | null;
    cost: string | null;
  }>(
    sql`SELECT count(*) AS requests,
               coalesce(sum(total_tokens), 0) AS tokens,
               coalesce(sum(cost_usd), 0) AS cost
          FROM usage_event${whereSql}`
  );
  const totalsRow = totalsRes.rows[0];
  const total = Number(totalsRow?.requests ?? 0);

  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(query.limit ?? USAGE_PAGE_SIZE)));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));

  const rowsRes = await db.execute(
    sql`SELECT * FROM usage_event${whereSql}
          ORDER BY created_at DESC
          LIMIT ${limit} OFFSET ${offset}`
  );

  return {
    totals: {
      requests: total,
      tokens: Number(totalsRow?.tokens ?? 0),
      costUsd: Number(totalsRow?.cost ?? 0),
    },
    rows: rowsRes.rows.map(rowFrom),
    limit,
    offset,
    total,
  };
}

/** Parse the shared filter/pagination params from a request URL. Does NOT read
 * userId — that's the caller's job (session for users, optional for admins). */
export function parseUsageParams(url: URL): Omit<UsageQuery, "userId"> {
  const sp = url.searchParams;
  const str = (k: string) => {
    const v = sp.get(k);
    return v && v.trim() ? v.trim() : undefined;
  };
  const num = (k: string) => {
    const v = sp.get(k);
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    // §10 A7: `since`/`until` (the names the page URL already used) and
    // `limit`/`offset` (what the SQL actually does) — `from`/`to`/`page`/
    // `pageSize` were three different vocabularies for two ideas.
    from: str("since"),
    to: str("until"),
    provider: str("provider"),
    model: str("model"),
    characterRef: str("character"),
    chatRef: str("chat"),
    q: str("q"),
    limit: num("limit"),
    offset: num("offset"),
  };
}

/** Distinct providers/models present in the log — for filter dropdowns.
 * Scoped to a user when `userId` is set (user route), unscoped for admin. */
export async function usageFacets(
  userId?: string
): Promise<{ providers: string[]; models: string[] }> {
  const where = userId ? eq(usageEvent.userId, userId) : undefined;
  const [provRes, modelRes] = await Promise.all([
    db.selectDistinct({ provider: usageEvent.provider }).from(usageEvent).where(where).orderBy(usageEvent.provider),
    db.selectDistinct({ model: usageEvent.model }).from(usageEvent).where(where).orderBy(usageEvent.model),
  ]);
  return {
    providers: provRes.map((r) => r.provider),
    models: modelRes.map((r) => r.model),
  };
}
