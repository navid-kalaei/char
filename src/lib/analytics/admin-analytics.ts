// Admin analytics queries (Phase 0: content/business metrics) over Postgres.
// Source of truth is usage_event (one row per inference) joined with the user
// table for demographics. Characters group by coalesce(character_name,
// character_id): new rows carry the denormalized name (see usage-log.ts), older
// rows fall back to the id. Everything is admin-only (callers are gated) and
// read-only.

import { and, asc, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import { db, usageEvent } from "@/db/index";
import { asNumOr0 as num, asStrArray } from "@/db/coerce";
import { USAGE_KIND_CHAT } from "@/lib/billing/usage-log";

export interface Range {
  from: Date | null;
  to: Date | null;
}

/** created_at range predicate as a bound SQL fragment (defaults to `true`).
 * `col` is a trusted column reference (never user input). Exported so the prompt
 * analytics module reuses it instead of re-implementing (fragility rule 3). */
export function rangeSql(r: Range, col: SQL = sql`created_at`): SQL {
  const parts: SQL[] = [];
  if (r.from) parts.push(sql`${col} >= ${r.from}`);
  if (r.to) parts.push(sql`${col} < ${r.to}`);
  return parts.length ? sql.join(parts, sql` AND `) : sql`true`;
}

const CHAR_KEY = sql`coalesce(nullif(character_name, ''), character_id)`;

/** Age bucket from the stored ISO birthdate — the ONE definition, shared by the
 * per-character demographics grid and a character's audience breakdown (they must
 * agree, or the same user lands in two different buckets across the two views;
 * `test:analytics-demographics` pins that). Every call site joins the "user"
 * table aliased `u`, so the fragment can reference `u.birthdate` unparameterized.
 * A malformed / NULL birthdate is 'unknown', never a silent 0-year age. */
const AGE_CASE = sql`
  CASE WHEN u.birthdate ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    CASE
      WHEN date_part('year', age((u.birthdate)::date)) < 18 THEN '<18'
      WHEN date_part('year', age((u.birthdate)::date)) < 25 THEN '18-24'
      WHEN date_part('year', age((u.birthdate)::date)) < 35 THEN '25-34'
      WHEN date_part('year', age((u.birthdate)::date)) < 45 THEN '35-44'
      ELSE '45+' END
  ELSE 'unknown' END`;

// ── Overview ────────────────────────────────────────────────────────────────
export interface Overview {
  totalUsers: number;
  totalChats: number;
  totalMessages: number;
  activeUsers: number; // distinct users with inference activity in range
  requests: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export async function getOverview(r: Range): Promise<Overview> {
  const where = rangeSql(r);
  const [userAgg, usageAgg] = await Promise.all([
    db.execute<{ users: string; chats: string; messages: string }>(
      sql`SELECT count(*) AS users,
                 coalesce(sum("chatCount"),0) AS chats,
                 coalesce(sum("messageCount"),0) AS messages
            FROM "user"`
    ),
    db.execute<{
      active: string;
      requests: string;
      tin: string;
      tout: string;
      cost: string;
    }>(
      sql`SELECT count(DISTINCT user_id) AS active,
                 count(*) AS requests,
                 coalesce(sum(prompt_tokens),0) AS tin,
                 coalesce(sum(completion_tokens),0) AS tout,
                 coalesce(sum(cost_usd),0) AS cost
            FROM usage_event WHERE ${where}`
    ),
  ]);
  const u = userAgg.rows[0];
  const e = usageAgg.rows[0];
  return {
    totalUsers: num(u?.users),
    totalChats: num(u?.chats),
    totalMessages: num(u?.messages),
    activeUsers: num(e?.active),
    requests: num(e?.requests),
    tokensIn: num(e?.tin),
    tokensOut: num(e?.tout),
    costUsd: num(e?.cost),
  };
}

// ── Memory maintenance cost (Concern 6 — meter the two memory calls together) ──
// The summariser and the entity extractor are two separate model calls that run
// per memory-maintenance boundary; each records a usage_event row (kind 'summary'
// / 'extraction'). Rolled up together here so "memory cost per turn" is ONE
// visible number rather than two hidden line items. The per-turn denominator is
// the count of user-facing chat generations (kind 'chat') in range. NOTE:
// detected content refusals are deliberately NOT billed/recorded in usage_event
// (§7 absorbs them as COGS), so this reflects *committed* memory cost only;
// adoption + refusal rates come from the behavioral event (memoryExtractionStats).
export interface MemoryMaintenance {
  /** Chat generations in range — the per-turn denominator. */
  turns: number;
  summaryCostUsd: number;
  extractionCostUsd: number;
  /** summary + extraction. */
  memoryCostUsd: number;
  /** memoryCostUsd / max(turns, 1). */
  costPerTurn: number;
  summaryCalls: number;
  extractionCalls: number;
}

export async function memoryMaintenance(r: Range): Promise<MemoryMaintenance> {
  const where = rangeSql(r);
  const { rows } = await db.execute<{
    turns: string;
    sum_cost: string;
    ext_cost: string;
    sum_calls: string;
    ext_calls: string;
  }>(
    sql`SELECT count(*) FILTER (WHERE kind = ${USAGE_KIND_CHAT}) AS turns,
               coalesce(sum(cost_usd) FILTER (WHERE kind = 'summary'), 0) AS sum_cost,
               coalesce(sum(cost_usd) FILTER (WHERE kind = 'extraction'), 0) AS ext_cost,
               count(*) FILTER (WHERE kind = 'summary') AS sum_calls,
               count(*) FILTER (WHERE kind = 'extraction') AS ext_calls
          FROM usage_event WHERE ${where}`
  );
  const x = rows[0];
  const turns = num(x?.turns);
  const summaryCostUsd = num(x?.sum_cost);
  const extractionCostUsd = num(x?.ext_cost);
  const memoryCostUsd = summaryCostUsd + extractionCostUsd;
  return {
    turns,
    summaryCostUsd,
    extractionCostUsd,
    memoryCostUsd,
    costPerTurn: memoryCostUsd / Math.max(turns, 1),
    summaryCalls: num(x?.sum_calls),
    extractionCalls: num(x?.ext_calls),
  };
}

// ── Top characters ────────────────────────────────────────────────────────────
export interface CharacterRow {
  character: string;
  requests: number;
  users: number;
  tokens: number;
  /** Distinct chat sessions (conversations) involving this character. Populated
   * by characterList/characterDetail; omitted by the lighter digest queries. */
  sessions?: number;
}

export async function topCharacters(r: Range, limit = 12): Promise<CharacterRow[]> {
  const where = rangeSql(r);
  const { rows } = await db.execute(
    sql`SELECT ${CHAR_KEY} AS character,
               count(*) AS requests,
               count(DISTINCT user_id) AS users,
               coalesce(sum(total_tokens),0) AS tokens
          FROM usage_event
         WHERE ${where} AND character_id IS NOT NULL
         GROUP BY 1
         ORDER BY requests DESC
         LIMIT ${limit}`
  );
  return rows.map((x) => ({
    character: String(x.character),
    requests: num(x.requests),
    users: num(x.users),
    tokens: num(x.tokens),
  }));
}

// ── Model usage ───────────────────────────────────────────────────────────────
export interface ModelRow {
  model: string;
  requests: number;
  tokens: number;
  costUsd: number;
}

export async function modelUsage(r: Range): Promise<ModelRow[]> {
  const where = rangeSql(r);
  const { rows } = await db.execute(
    sql`SELECT model,
               count(*) AS requests,
               coalesce(sum(total_tokens),0) AS tokens,
               coalesce(sum(cost_usd),0) AS cost
          FROM usage_event WHERE ${where}
         GROUP BY model ORDER BY requests DESC`
  );
  return rows.map((x) => ({
    model: String(x.model),
    requests: num(x.requests),
    tokens: num(x.tokens),
    costUsd: num(x.cost),
  }));
}

// ── Model × character (top model per character) ───────────────────────────────
export interface ModelPerCharacter {
  character: string;
  topModel: string;
  topModelRequests: number;
  totalRequests: number;
}

export async function modelPerCharacter(r: Range, limit = 12): Promise<ModelPerCharacter[]> {
  const where = rangeSql(r);
  const { rows } = await db.execute(
    sql`SELECT ${CHAR_KEY} AS character, model, count(*) AS requests
          FROM usage_event
         WHERE ${where} AND character_id IS NOT NULL
         GROUP BY 1, 2`
  );
  // Reduce to the dominant model per character.
  const byChar = new Map<string, { total: number; top: string; topN: number }>();
  for (const x of rows) {
    const c = String(x.character);
    const req = num(x.requests);
    const cur = byChar.get(c) ?? { total: 0, top: String(x.model), topN: 0 };
    cur.total += req;
    if (req > cur.topN) {
      cur.topN = req;
      cur.top = String(x.model);
    }
    byChar.set(c, cur);
  }
  return [...byChar.entries()]
    .map(([character, v]) => ({
      character,
      topModel: v.top,
      topModelRequests: v.topN,
      totalRequests: v.total,
    }))
    .sort((a, b) => b.totalRequests - a.totalRequests)
    .slice(0, limit);
}

// ── Initial model (each user's first-ever model) ─────────────────────────────
export async function initialModel(): Promise<ModelRow[]> {
  const { rows } = await db.execute(
    sql`SELECT model, count(*) AS requests
          FROM (
            SELECT DISTINCT ON (user_id) user_id, model
              FROM usage_event ORDER BY user_id, created_at ASC
          ) t
         GROUP BY model ORDER BY requests DESC`
  );
  return rows.map((x) => ({
    model: String(x.model),
    requests: num(x.requests),
    tokens: 0,
    costUsd: 0,
  }));
}

// ── Mid-chat model switches ──────────────────────────────────────────────────
export interface MidChatSwitches {
  chatsWithSwitch: number;
  totalChats: number;
  sample: { character: string; models: string[] }[];
}

export async function midChatSwitches(r: Range, sampleLimit = 8): Promise<MidChatSwitches> {
  const where = rangeSql(r);
  const { rows } = await db.execute(
    sql`SELECT chat_id,
               max(${CHAR_KEY}) AS character,
               count(DISTINCT model) AS models,
               array_agg(DISTINCT model) AS model_list
          FROM usage_event
         WHERE ${where} AND chat_id IS NOT NULL
         GROUP BY chat_id`
  );
  const withSwitch = rows.filter((x) => num(x.models) > 1);
  return {
    chatsWithSwitch: withSwitch.length,
    totalChats: rows.length,
    sample: withSwitch.slice(0, sampleLimit).map((x) => ({
      character: x.character ? String(x.character) : "—",
      models: asStrArray(x.model_list),
    })),
  };
}

// ── Age / gender per character ───────────────────────────────────────────────
export interface DemographicCell {
  character: string;
  gender: string;
  ageBucket: string;
  users: number;
}

export async function demographicsPerCharacter(r: Range): Promise<DemographicCell[]> {
  const where = rangeSql(r, sql`ue.created_at`);
  const { rows } = await db.execute(
    sql`SELECT ${CHAR_KEY} AS character,
               coalesce(nullif(u.gender, ''), 'unknown') AS gender,
               ${AGE_CASE} AS age_bucket,
               count(DISTINCT ue.user_id) AS users
          FROM usage_event ue
          JOIN "user" u ON u.id = ue.user_id
         WHERE ${where} AND ue.character_id IS NOT NULL
         GROUP BY 1, 2, 3`
  );
  return rows.map((x) => ({
    character: String(x.character),
    gender: String(x.gender),
    ageBucket: String(x.age_bucket),
    users: num(x.users),
  }));
}

// ── Time series ───────────────────────────────────────────────────────────────
export interface DailyPoint {
  day: string; // YYYY-MM-DD
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  requests: number;
  activeUsers: number;
}

export async function dailySeries(r: Range): Promise<DailyPoint[]> {
  const where = rangeSql(r);
  const { rows } = await db.execute(
    sql`SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
               coalesce(sum(prompt_tokens),0) AS tin,
               coalesce(sum(completion_tokens),0) AS tout,
               coalesce(sum(cost_usd),0) AS cost,
               count(*) AS requests,
               count(DISTINCT user_id) AS active
          FROM usage_event WHERE ${where}
         GROUP BY 1 ORDER BY 1`
  );
  return rows.map((x) => ({
    day: String(x.day),
    tokensIn: num(x.tin),
    tokensOut: num(x.tout),
    costUsd: num(x.cost),
    requests: num(x.requests),
    activeUsers: num(x.active),
  }));
}

// ── Chat-run duration (from chat files; moves to PG in the metadata migration) ─
export interface ChatRunStats {
  count: number;
  avgMs: number;
  medianMs: number;
  buckets: { label: string; count: number }[];
}

const DURATION_BUCKETS: { label: string; maxMs: number }[] = [
  { label: "<1m", maxMs: 60_000 },
  { label: "1–5m", maxMs: 5 * 60_000 },
  { label: "5–30m", maxMs: 30 * 60_000 },
  { label: "30m–2h", maxMs: 2 * 60 * 60_000 },
  { label: "2h+", maxMs: Infinity },
];

/**
 * All qualifying chat-run durations (ms) in ONE bounded query — the duration of
 * a chat is (its last message's `at`, by seq) − (its first message's `at`, by
 * seq). Mirrors the old per-chat rule exactly: non-deleted chats only, ≥2
 * messages, strictly-positive duration. `userId` null = platform-wide; a number
 * caps the qualifying chats (the platform sweep's safety bound — only changes
 * results above the cap, which the JS version bounded too). Replaces the old
 * N-queries-per-user chat-tree load.
 */
async function chatRunDurations(userId: string | null, maxChats?: number): Promise<number[]> {
  const scope = userId ? sql` AND c.user_id = ${userId}` : sql``;
  const limit = maxChats != null ? sql` LIMIT ${maxChats}` : sql``;
  const { rows } = await db.execute<{ duration: string }>(sql`
    SELECT (array_agg(cm.at ORDER BY cm.seq DESC))[1]
         - (array_agg(cm.at ORDER BY cm.seq ASC))[1] AS duration
      FROM chat_message cm
      JOIN chat c ON c.id = cm.chat_id
     WHERE NOT EXISTS (
             SELECT 1 FROM chat_deleted d
              WHERE d.user_id = c.user_id AND d.item_id = c.id
           )${scope}
     GROUP BY cm.chat_id
    HAVING count(*) >= 2
       AND (array_agg(cm.at ORDER BY cm.seq DESC))[1]
         - (array_agg(cm.at ORDER BY cm.seq ASC))[1] > 0${limit}`);
  return rows.map((r) => Number(r.duration));
}

function bucketDurations(durations: number[]): ChatRunStats {
  const counts = DURATION_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  for (const d of durations) {
    const i = DURATION_BUCKETS.findIndex((b) => d < b.maxMs);
    // index is always in range (findIndex hit, or the last bucket on -1)
    const bucket = counts[i === -1 ? counts.length - 1 : i];
    if (bucket) bucket.count++;
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] ?? 0 : 0;
  const avg = durations.length ? durations.reduce((s, d) => s + d, 0) / durations.length : 0;
  return { count: durations.length, avgMs: avg, medianMs: median, buckets: counts };
}

export async function chatRunStats(maxChats = 5000): Promise<ChatRunStats> {
  try {
    return bucketDurations(await chatRunDurations(null, maxChats));
  } catch {
    return bucketDurations([]);
  }
}

/** Chat-run duration stats for ONE user (per-user Activity tab). */
export async function userChatRuns(userId: string): Promise<ChatRunStats> {
  try {
    return bucketDurations(await chatRunDurations(userId));
  } catch {
    return bucketDurations([]);
  }
}

// ── Per-user model facts (Activity tab) ───────────────────────────────────────
export interface UserModels {
  initial: string | null;
  models: ModelRow[];
}

export async function userModels(userId: string): Promise<UserModels> {
  const [first, models] = await Promise.all([
    // Simple filtered read → query builder. (The aggregate below stays raw.)
    db
      .select({ model: usageEvent.model })
      .from(usageEvent)
      .where(eq(usageEvent.userId, userId))
      .orderBy(asc(usageEvent.createdAt))
      .limit(1),
    db.execute(
      sql`SELECT model, count(*) AS requests, coalesce(sum(total_tokens),0) AS tokens,
                 coalesce(sum(cost_usd),0) AS cost
            FROM usage_event WHERE user_id = ${userId} GROUP BY model ORDER BY requests DESC`
    ),
  ]);
  return {
    initial: first[0]?.model ?? null,
    models: models.rows.map((x) => ({
      model: String(x.model),
      requests: num(x.requests),
      tokens: num(x.tokens),
      costUsd: num(x.cost),
    })),
  };
}

export async function userMidChatSwitches(
  userId: string,
  r: Range
): Promise<{ chatsWithSwitch: number; totalChats: number; sample: { character: string; models: string[] }[] }> {
  const where = sql`user_id = ${userId} AND chat_id IS NOT NULL AND ${rangeSql(r)}`;
  const { rows } = await db.execute(
    sql`SELECT chat_id, max(${CHAR_KEY}) AS character,
               count(DISTINCT model) AS models, array_agg(DISTINCT model) AS model_list
          FROM usage_event WHERE ${where} GROUP BY chat_id`
  );
  const sw = rows.filter((x) => num(x.models) > 1);
  return {
    chatsWithSwitch: sw.length,
    totalChats: rows.length,
    sample: sw.slice(0, 8).map((x) => ({
      character: x.character ? String(x.character) : "—",
      models: asStrArray(x.model_list),
    })),
  };
}

// Per chat SESSION: the model(s) used (in order of first use) and whether the
// model changed mid-session. Derived from the inference log — every usage_event
// row carries chat_id + model + created_at, so the model timeline per chat is
// exact. Answers "what model for which chat, and did he switch mid-chat".
export interface ChatModelRow {
  chatId: string;
  character: string;
  /** Each model with the timestamp it was FIRST used in this chat, in order.
   * For a switched chat, the 2nd+ entries' `atMs` are the switch moments. */
  timeline: { model: string; atMs: number }[];
  switched: boolean;
  requests: number;
  lastAtMs: number;
}

export async function userChatModels(userId: string, limit = 40): Promise<ChatModelRow[]> {
  const { rows } = await db.execute(
    sql`SELECT chat_id AS "chatId",
               max(${CHAR_KEY}) AS character,
               model,
               extract(epoch FROM min(created_at)) * 1000 AS first_at,
               count(*) AS requests
          FROM usage_event
         WHERE user_id = ${userId} AND chat_id IS NOT NULL AND model IS NOT NULL
         GROUP BY chat_id, model`
  );
  const byChat = new Map<
    string,
    { character: string; models: { model: string; atMs: number }[]; req: number; lastAt: number }
  >();
  for (const r of rows) {
    const id = String(r.chatId);
    const e = byChat.get(id) ?? { character: "—", models: [], req: 0, lastAt: 0 };
    const atMs = num(r.first_at);
    e.models.push({ model: String(r.model), atMs });
    e.req += num(r.requests);
    e.lastAt = Math.max(e.lastAt, atMs);
    if (r.character) e.character = String(r.character);
    byChat.set(id, e);
  }
  return [...byChat.entries()]
    .map(([chatId, e]) => {
      const timeline = e.models.sort((a, b) => a.atMs - b.atMs);
      return {
        chatId,
        character: e.character,
        timeline,
        switched: timeline.length > 1,
        requests: e.req,
        lastAtMs: e.lastAt,
      };
    })
    .sort((a, b) => b.lastAtMs - a.lastAtMs)
    .slice(0, limit);
}

// ── Drill-down: full list + per-item detail (for the "View all" pages) ────────

function likeEsc(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export interface ListResult<T> {
  rows: T[];
  total: number;
}

const CHAR_SORT: Record<string, SQL> = {
  requests: sql`requests`,
  sessions: sql`sessions`,
  users: sql`users`,
  tokens: sql`tokens`,
  name: sql`lower(${CHAR_KEY})`,
};

export async function characterList(
  r: Range,
  opts: { q: string; sort: string; dir: "asc" | "desc"; limit: number; offset: number }
): Promise<ListResult<CharacterRow>> {
  const sortCol = CHAR_SORT[opts.sort] ?? CHAR_SORT.requests;
  const dir = opts.dir === "asc" ? sql`ASC` : sql`DESC`;
  let where = sql`${rangeSql(r)} AND character_id IS NOT NULL`;
  if (opts.q) where = sql`${where} AND ${CHAR_KEY} ILIKE ${likeEsc(opts.q)}`;
  const base = sql`FROM usage_event WHERE ${where} GROUP BY ${CHAR_KEY}`;
  const totalRes = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM (SELECT 1 ${base}) t`);
  const { rows } = await db.execute(
    sql`SELECT ${CHAR_KEY} AS character, count(*) AS requests, count(DISTINCT user_id) AS users,
               count(DISTINCT chat_id) AS sessions, coalesce(sum(total_tokens),0) AS tokens
          ${base} ORDER BY ${sortCol} ${dir} NULLS LAST, ${CHAR_KEY} ASC
          LIMIT ${opts.limit} OFFSET ${opts.offset}`
  );
  return {
    total: num(totalRes.rows[0]?.n),
    rows: rows.map((x) => ({
      character: String(x.character),
      requests: num(x.requests),
      users: num(x.users),
      sessions: num(x.sessions),
      tokens: num(x.tokens),
    })),
  };
}

const MODEL_SORT: Record<string, SQL> = {
  requests: sql`requests`,
  tokens: sql`tokens`,
  cost: sql`cost`,
  users: sql`users`,
  name: sql`model`,
};

export interface ModelListRow extends ModelRow {
  users: number;
}

export async function modelList(
  r: Range,
  opts: { q: string; sort: string; dir: "asc" | "desc"; limit: number; offset: number }
): Promise<ListResult<ModelListRow>> {
  const sortCol = MODEL_SORT[opts.sort] ?? MODEL_SORT.requests;
  const dir = opts.dir === "asc" ? sql`ASC` : sql`DESC`;
  let where = rangeSql(r);
  if (opts.q) where = sql`${where} AND model ILIKE ${likeEsc(opts.q)}`;
  const base = sql`FROM usage_event WHERE ${where} GROUP BY model`;
  const totalRes = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM (SELECT 1 ${base}) t`);
  const { rows } = await db.execute(
    sql`SELECT model, count(*) AS requests, coalesce(sum(total_tokens),0) AS tokens,
               coalesce(sum(cost_usd),0) AS cost, count(DISTINCT user_id) AS users
          ${base} ORDER BY ${sortCol} ${dir} NULLS LAST, model ASC
          LIMIT ${opts.limit} OFFSET ${opts.offset}`
  );
  return {
    total: num(totalRes.rows[0]?.n),
    rows: rows.map((x) => ({
      model: String(x.model),
      requests: num(x.requests),
      tokens: num(x.tokens),
      costUsd: num(x.cost),
      users: num(x.users),
    })),
  };
}

export interface UserSlice {
  userId: string;
  email: string | null;
  requests: number;
  sessions: number;
  tokens: number;
  lastAtMs: number;
}

export interface CharacterDetail {
  character: string;
  requests: number;
  sessions: number;
  users: number;
  tokens: number;
  costUsd: number;
  models: ModelRow[];
  audience: DemographicCell[];
  topUsers: UserSlice[];
  daily: { day: string; requests: number }[];
}

/** The heaviest users of whatever `where` selects (a character, a model — the
 * fragment is a trusted bound predicate over usage_event, never user input).
 * Shared verbatim by characterDetail/modelDetail: same columns, same ordering,
 * same cap. */
async function topUsersByWhere(where: SQL): Promise<UserSlice[]> {
  const { rows } = await db.execute(
    sql`SELECT user_id, u.email, count(*) AS requests, count(DISTINCT chat_id) AS sessions,
               coalesce(sum(total_tokens),0) AS tokens, extract(epoch FROM max(created_at)) * 1000 AS last_at
          FROM usage_event LEFT JOIN "user" u ON u.id = user_id
         WHERE ${where} GROUP BY user_id, u.email ORDER BY requests DESC LIMIT 15`
  );
  return rows.map((x) => ({
    userId: String(x.user_id),
    email: x.email ? String(x.email) : null,
    requests: num(x.requests),
    sessions: num(x.sessions),
    tokens: num(x.tokens),
    lastAtMs: num(x.last_at),
  }));
}

/** Requests per day for whatever `where` selects — the detail pages' sparkline.
 * (NOT dailySeries, which aggregates a much richer per-day shape platform-wide.) */
async function dailyRequestsByWhere(where: SQL): Promise<{ day: string; requests: number }[]> {
  const { rows } = await db.execute(
    sql`SELECT to_char(date_trunc('day', created_at),'YYYY-MM-DD') AS day, count(*) AS requests
          FROM usage_event WHERE ${where} GROUP BY 1 ORDER BY 1`
  );
  return rows.map((x) => ({ day: String(x.day), requests: num(x.requests) }));
}

export async function characterDetail(r: Range, key: string): Promise<CharacterDetail | null> {
  const where = sql`${CHAR_KEY} = ${key} AND ${rangeSql(r)}`;
  const [summary, models, audience, topUsers, daily] = await Promise.all([
    db.execute(
      sql`SELECT count(*) AS requests, count(DISTINCT user_id) AS users,
                 count(DISTINCT chat_id) AS sessions,
                 coalesce(sum(total_tokens),0) AS tokens, coalesce(sum(cost_usd),0) AS cost
            FROM usage_event WHERE ${where}`
    ),
    db.execute(
      sql`SELECT model, count(*) AS requests, coalesce(sum(total_tokens),0) AS tokens,
                 coalesce(sum(cost_usd),0) AS cost
            FROM usage_event WHERE ${where} GROUP BY model ORDER BY requests DESC`
    ),
    // character_name/character_id/created_at live only in usage_event and
    // gender/birthdate/email only in "user", so bare names stay unambiguous
    // after the join — the shared `where` works as-is.
    db.execute(
      sql`SELECT coalesce(nullif(u.gender,''),'unknown') AS gender, ${AGE_CASE} AS age_bucket,
                 count(DISTINCT user_id) AS users
            FROM usage_event JOIN "user" u ON u.id = user_id
           WHERE ${where} GROUP BY 1, 2`
    ),
    topUsersByWhere(where),
    dailyRequestsByWhere(where),
  ]);
  const s = summary.rows[0];
  if (!s || num(s.requests) === 0) return null;
  return {
    character: key,
    requests: num(s.requests),
    sessions: num(s.sessions),
    users: num(s.users),
    tokens: num(s.tokens),
    costUsd: num(s.cost),
    models: models.rows.map((x) => ({ model: String(x.model), requests: num(x.requests), tokens: num(x.tokens), costUsd: num(x.cost) })),
    audience: audience.rows.map((x) => ({ character: key, gender: String(x.gender), ageBucket: String(x.age_bucket), users: num(x.users) })),
    topUsers,
    daily,
  };
}

export interface ModelDetail {
  model: string;
  requests: number;
  users: number;
  characters: number;
  tokens: number;
  costUsd: number;
  topCharacters: CharacterRow[];
  topUsers: UserSlice[];
  daily: { day: string; requests: number }[];
}

export async function modelDetail(r: Range, model: string): Promise<ModelDetail | null> {
  const where = sql`model = ${model} AND ${rangeSql(r)}`;
  const [summary, chars, topUsers, daily] = await Promise.all([
    db.execute(
      sql`SELECT count(*) AS requests, count(DISTINCT user_id) AS users,
                 count(DISTINCT ${CHAR_KEY}) AS characters,
                 coalesce(sum(total_tokens),0) AS tokens, coalesce(sum(cost_usd),0) AS cost
            FROM usage_event WHERE ${where}`
    ),
    db.execute(
      sql`SELECT ${CHAR_KEY} AS character, count(*) AS requests, count(DISTINCT user_id) AS users,
                 coalesce(sum(total_tokens),0) AS tokens
            FROM usage_event WHERE ${where} AND character_id IS NOT NULL
           GROUP BY 1 ORDER BY requests DESC LIMIT 15`
    ),
    topUsersByWhere(where),
    dailyRequestsByWhere(where),
  ]);
  const s = summary.rows[0];
  if (!s || num(s.requests) === 0) return null;
  return {
    model,
    requests: num(s.requests),
    users: num(s.users),
    characters: num(s.characters),
    tokens: num(s.tokens),
    costUsd: num(s.cost),
    topCharacters: chars.rows.map((x) => ({ character: String(x.character), requests: num(x.requests), users: num(x.users), tokens: num(x.tokens) })),
    topUsers,
    daily,
  };
}

// Per-chat model timeline for the admin chat viewer: the ordered (model,
// timestamp) sequence of CHAT inferences (kind='chat' only — the summariser runs
// on its own model and must not look like a switch). Keyed by chat_id so the
// viewer can mark, inline, where the model changed and for how long.
export type ModelTimeline = Record<string, { model: string; atMs: number }[]>;

export async function chatModelTimelines(userId: string): Promise<ModelTimeline> {
  const rows = await db
    .select({
      chatId: usageEvent.chatId,
      model: usageEvent.model,
      atMs: sql<number>`extract(epoch FROM ${usageEvent.createdAt}) * 1000`,
    })
    .from(usageEvent)
    .where(
      and(
        eq(usageEvent.userId, userId),
        isNotNull(usageEvent.chatId),
        isNotNull(usageEvent.model),
        eq(usageEvent.kind, USAGE_KIND_CHAT)
      )
    )
    .orderBy(asc(usageEvent.chatId), asc(usageEvent.createdAt));
  const map: ModelTimeline = {};
  for (const r of rows) {
    if (r.chatId) (map[r.chatId] ??= []).push({ model: r.model, atMs: num(r.atMs) });
  }
  return map;
}

/** Which characters THIS user interacts with most (by inferences). */
export async function userTopCharacters(userId: string, r: Range, limit = 8): Promise<CharacterRow[]> {
  const where = sql`user_id = ${userId} AND character_id IS NOT NULL AND ${rangeSql(r)}`;
  const { rows } = await db.execute(
    sql`SELECT ${CHAR_KEY} AS character, count(*) AS requests,
               coalesce(sum(total_tokens),0) AS tokens
          FROM usage_event WHERE ${where}
         GROUP BY 1 ORDER BY requests DESC LIMIT ${limit}`
  );
  return rows.map((x) => ({
    character: String(x.character),
    requests: num(x.requests),
    users: 1,
    tokens: num(x.tokens),
  }));
}
