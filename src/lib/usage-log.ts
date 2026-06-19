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
import { pgPool } from "./auth/db";

export interface UsageEvent {
  userId: string;
  /** Which inference produced this row. */
  kind: "chat" | "summary";
  /** ST chat_completion_source id (see lib/providers). */
  provider: string;
  model: string;
  chatId?: string | null;
  /** The exact message this generation produced (ChatMessage.id), so the export
   * can attach per-message token/latency metrics. Null for the summariser and
   * for messages created before message-ids shipped. */
  messageId?: string | null;
  /** Which swipe slot of `messageId` this generation filled. 0 for a fresh
   * reply, N for the Nth regeneration/swipe. Null when not a chat generation. */
  swipeId?: number | null;
  characterId?: string | null;
  /** Character display name, denormalized at write time so cross-user character
   * analytics group by a stable, readable key (characters are per-user copies,
   * so character_id alone splits the same character across users). */
  characterName?: string | null;
  promptTokens: number;
  completionTokens: number;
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
}

export interface UsageRow {
  id: string;
  userId: string;
  createdAt: string;
  kind: string;
  provider: string;
  model: string;
  chatId: string | null;
  messageId: string | null;
  swipeId: number | null;
  characterId: string | null;
  characterName: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokenSource: string;
  ttftMs: number | null;
  generationDurationMs: number | null;
  costUsd: number;
  priceKnown: boolean;
}

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS usage_event (
    id                UUID PRIMARY KEY,
    user_id           TEXT          NOT NULL,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    kind              TEXT          NOT NULL,
    provider          TEXT          NOT NULL,
    model             TEXT          NOT NULL,
    chat_id           TEXT,
    message_id        TEXT,
    swipe_id          INTEGER,
    character_id      TEXT,
    character_name    TEXT,
    prompt_tokens     INTEGER       NOT NULL,
    completion_tokens INTEGER       NOT NULL,
    total_tokens      INTEGER       NOT NULL,
    token_source      TEXT          NOT NULL,
    ttft_ms           INTEGER,
    generation_duration_ms INTEGER,
    cost_usd          NUMERIC(12,6) NOT NULL,
    price_known       BOOLEAN       NOT NULL DEFAULT true
  )`;
const CREATE_USER_IDX = `
  CREATE INDEX IF NOT EXISTS usage_event_user_created_idx
    ON usage_event (user_id, created_at DESC)`;
const CREATE_CREATED_IDX = `
  CREATE INDEX IF NOT EXISTS usage_event_created_idx
    ON usage_event (created_at DESC)`;

// Memoize the PROMISE (not a boolean): concurrent first-requests await the same
// DDL run instead of racing two CREATEs. On failure we reset the memo so a
// transient error (DB not ready at boot) retries on the next call rather than
// poisoning capture for the whole process lifetime.
let ensurePromise: Promise<void> | null = null;
function ensureUsageTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pgPool.query(CREATE_TABLE);
      await pgPool.query(CREATE_USER_IDX);
      await pgPool.query(CREATE_CREATED_IDX);
      // Added after the table shipped — backfill the columns onto existing DBs.
      await pgPool.query(`ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS character_name TEXT`);
      // Per-message observability (message_id/swipe_id linkage + latency).
      await pgPool.query(`ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS message_id TEXT`);
      await pgPool.query(`ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS swipe_id INTEGER`);
      await pgPool.query(`ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS ttft_ms INTEGER`);
      await pgPool.query(
        `ALTER TABLE usage_event ADD COLUMN IF NOT EXISTS generation_duration_ms INTEGER`
      );
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

/**
 * Record one inference. Fire-and-forget: best-effort, swallows every error.
 * Call as `void recordUsage(...)` — never await it on a hot/stream path.
 */
export async function recordUsage(e: UsageEvent): Promise<void> {
  try {
    await ensureUsageTable();
    const prompt = Math.max(0, Math.round(e.promptTokens));
    const completion = Math.max(0, Math.round(e.completionTokens));
    const total = prompt + completion;
    await pgPool.query(
      `INSERT INTO usage_event
         (id, user_id, kind, provider, model, chat_id, message_id, swipe_id,
          character_id, character_name,
          prompt_tokens, completion_tokens, total_tokens,
          token_source, ttft_ms, generation_duration_ms, cost_usd, price_known)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        randomUUID(),
        e.userId,
        e.kind,
        e.provider,
        e.model,
        e.chatId ?? null,
        e.messageId ?? null,
        e.swipeId ?? null,
        e.characterId ?? null,
        e.characterName ?? null,
        prompt,
        completion,
        total,
        e.tokenSource,
        e.ttftMs ?? null,
        e.generationDurationMs ?? null,
        e.costUsd,
        e.priceKnown,
      ]
    );
    // Keep the denormalized lifetime totals on the user row fresh (admin list
    // reads/sorts these as columns). Incremental += — no recompute. Separate,
    // still best-effort: a missing user row or column just no-ops/logs, and the
    // usage_event INSERT above already persisted, so the backfill script can
    // always reconcile. "sent" = prompt/input, "received" = completion/output.
    await pgPool.query(
      `UPDATE "user"
         SET "tokensSent" = "tokensSent" + $2,
             "tokensReceived" = "tokensReceived" + $3
       WHERE "id" = $1`,
      [e.userId, prompt, completion]
    );
  } catch (err) {
    console.warn("[usage-log] recordUsage failed (swallowed):", err);
  }
}

export interface UsageQuery {
  /** When set, scope strictly to this user. The user route ALWAYS sets it from
   * the session; the admin route sets it only when filtering by a user. */
  userId?: string;
  /** Inclusive lower bound (ISO date/datetime string). */
  from?: string;
  /** Exclusive upper bound (ISO date/datetime string). */
  to?: string;
  provider?: string;
  /** Exact model match. */
  model?: string;
  /** Exact character id match. */
  characterId?: string;
  /** Exact chat id match. */
  chatId?: string;
  /** Free-text — ILIKE across model / provider / character_id / chat_id. */
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface UsageResult {
  totals: { requests: number; tokens: number; costUsd: number };
  rows: UsageRow[];
  page: number;
  pageSize: number;
  total: number;
}

const MAX_PAGE_SIZE = 200;

function rowFrom(r: Record<string, unknown>): UsageRow {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : String(r.created_at),
    kind: String(r.kind),
    provider: String(r.provider),
    model: String(r.model),
    chatId: r.chat_id == null ? null : String(r.chat_id),
    messageId: r.message_id == null ? null : String(r.message_id),
    swipeId: r.swipe_id == null ? null : Number(r.swipe_id),
    characterId: r.character_id == null ? null : String(r.character_id),
    characterName: r.character_name == null ? null : String(r.character_name),
    promptTokens: Number(r.prompt_tokens),
    completionTokens: Number(r.completion_tokens),
    totalTokens: Number(r.total_tokens),
    tokenSource: String(r.token_source),
    ttftMs: r.ttft_ms == null ? null : Number(r.ttft_ms),
    generationDurationMs:
      r.generation_duration_ms == null ? null : Number(r.generation_duration_ms),
    costUsd: Number(r.cost_usd),
    priceKnown: Boolean(r.price_known),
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
  await ensureUsageTable();
  const { rows } = await pgPool.query(
    `SELECT chat_id, message_id, swipe_id, model, provider,
            extract(epoch FROM created_at) * 1000 AS at_ms,
            prompt_tokens, completion_tokens, total_tokens,
            token_source, ttft_ms, generation_duration_ms
       FROM usage_event
      WHERE user_id = $1 AND kind = 'chat' AND chat_id IS NOT NULL AND model IS NOT NULL
      ORDER BY created_at ASC`,
    [userId]
  );
  return rows.map((r) => ({
    chatId: String(r.chat_id),
    messageId: r.message_id == null ? null : String(r.message_id),
    swipeId: r.swipe_id == null ? null : Number(r.swipe_id),
    model: String(r.model),
    provider: String(r.provider),
    atMs: Number(r.at_ms),
    promptTokens: Number(r.prompt_tokens),
    completionTokens: Number(r.completion_tokens),
    totalTokens: Number(r.total_tokens),
    tokenSource: String(r.token_source),
    ttftMs: r.ttft_ms == null ? null : Number(r.ttft_ms),
    generationDurationMs:
      r.generation_duration_ms == null ? null : Number(r.generation_duration_ms),
  }));
}

/**
 * Filtered, paginated usage query shared by the user and admin routes. All
 * inputs go through $n placeholders — no string interpolation into SQL. The
 * caller is responsible for the isolation guard: the user route MUST pass its
 * session userId; the admin route passes one only when filtering.
 */
export async function queryUsage(query: UsageQuery): Promise<UsageResult> {
  await ensureUsageTable();

  const where: string[] = [];
  const params: unknown[] = [];
  const add = (clause: string, value: unknown) => {
    params.push(value);
    where.push(clause.replace("$?", `$${params.length}`));
  };

  if (query.userId) add("user_id = $?", query.userId);
  if (query.from) add("created_at >= $?", query.from);
  if (query.to) add("created_at < $?", query.to);
  if (query.provider) add("provider = $?", query.provider);
  if (query.model) add("model = $?", query.model);
  if (query.characterId) add("character_id = $?", query.characterId);
  if (query.chatId) add("chat_id = $?", query.chatId);
  if (query.q && query.q.trim()) {
    const needle = `%${query.q.trim()}%`;
    params.push(needle);
    const p = `$${params.length}`;
    where.push(
      `(model ILIKE ${p} OR provider ILIKE ${p} OR character_id ILIKE ${p} OR chat_id ILIKE ${p})`
    );
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const totalsRes = await pgPool.query<{
    requests: string;
    tokens: string | null;
    cost: string | null;
  }>(
    `SELECT count(*) AS requests,
            coalesce(sum(total_tokens), 0) AS tokens,
            coalesce(sum(cost_usd), 0) AS cost
       FROM usage_event ${whereSql}`,
    params
  );
  const totalsRow = totalsRes.rows[0];
  const total = Number(totalsRow?.requests ?? 0);

  const page = Math.max(1, Math.floor(query.page ?? 1));
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Math.floor(query.pageSize ?? 50))
  );
  const offset = (page - 1) * pageSize;

  const rowsRes = await pgPool.query(
    `SELECT * FROM usage_event ${whereSql}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );

  return {
    totals: {
      requests: total,
      tokens: Number(totalsRow?.tokens ?? 0),
      costUsd: Number(totalsRow?.cost ?? 0),
    },
    rows: rowsRes.rows.map(rowFrom),
    page,
    pageSize,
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
    from: str("from"),
    to: str("to"),
    provider: str("provider"),
    model: str("model"),
    characterId: str("character"),
    chatId: str("chat"),
    q: str("q"),
    page: num("page"),
    pageSize: num("pageSize"),
  };
}

/** Distinct providers/models present in the log — for filter dropdowns.
 * Scoped to a user when `userId` is set (user route), unscoped for admin. */
export async function usageFacets(
  userId?: string
): Promise<{ providers: string[]; models: string[] }> {
  await ensureUsageTable();
  const where = userId ? "WHERE user_id = $1" : "";
  const params = userId ? [userId] : [];
  const [provRes, modelRes] = await Promise.all([
    pgPool.query<{ provider: string }>(
      `SELECT DISTINCT provider FROM usage_event ${where} ORDER BY provider`,
      params
    ),
    pgPool.query<{ model: string }>(
      `SELECT DISTINCT model FROM usage_event ${where} ORDER BY model`,
      params
    ),
  ]);
  return {
    providers: provRes.rows.map((r) => r.provider),
    models: modelRes.rows.map((r) => r.model),
  };
}
