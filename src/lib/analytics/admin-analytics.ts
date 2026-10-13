// Admin analytics queries (Phase 0: content/business metrics) over Postgres.
// Source of truth is usage_event (one row per inference) joined with the user
// table for demographics. Characters group by coalesce(character_name,
// character_id): new rows carry the denormalized name (see usage-log.ts), older
// rows fall back to the id. Everything is admin-only (callers are gated) and
// read-only.

import { and, asc, eq, inArray, isNotNull, sql, type SQL, gt } from "drizzle-orm";
import { chat as chatTable, db, usageEvent } from "@/db/index";
import { asNumOr0 as num, asNumOrNull, asStrArray, reqNum } from "@/db/coerce";
import {
  CREATOR_BUILD_SECTIONS,
  CREATOR_STAGE_LABEL,
  type CreatorBuildSection,
} from "@/lib/characters/creator-schema";
import { USAGE_KIND_CHAT } from "@/lib/billing/usage-log";
import { displayNowMs } from "@/lib/now";
import { PLAYGROUND_USAGE_TASK } from "@/lib/prompts/playground";
import {
  IMAGE_LEDGER_META_KIND,
  IMAGE_RESERVE_MODEL_PREFIX,
} from "@/lib/images/image-catalog";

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

/** A range as the inclusive UTC days a daily chart spans (`fillDailySeries`):
 *  `to` is today on the DISPLAY clock when the range is open-ended; an
 *  all-time range has no `from`, so the chart starts at its first active day. */
export function rangeDays(r: Range): { from?: string; to: string } {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return {
    from: r.from ? day(r.from.getTime()) : undefined,
    // `to` is exclusive in rangeSql, so its last day is the millisecond before.
    to: day(r.to ? r.to.getTime() - 1 : displayNowMs()),
  };
}

const CHAR_KEY = sql`coalesce(nullif(character_name, ''), character_id)`;

/** Age bucket from the stored ISO birthdate — the ONE definition, shared by the
 * per-character demographics grid and a character's audience breakdown (they must
 * agree, or the same user lands in two different buckets across the two views;
 * `test:analytics-demographics` pins that). Every call site joins the "user"
 * table aliased `u`, so the fragment can reference `u.birthdate` unparameterized.
 * A malformed / NULL birthdate is 'unknown', never a silent 0-year age. */
/* Ages are measured at the DISPLAY instant (lib/now.ts), bound — single-arg
 * `age()` reads CURRENT_DATE, which a pinned CHAR_FAKE_NOW can't reach. A
 * function, not a const, so the instant is read per query. This is a report,
 * never the 18+ gate (that is `ageFromBirthdate`, on the real clock). */
const ageCase = (): SQL => {
  const on = sql`${new Date(displayNowMs()).toISOString()}::timestamptz::date`;
  return sql`
  CASE WHEN u.birthdate ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    CASE
      WHEN date_part('year', age(${on}, (u.birthdate)::date)) < 18 THEN '<18'
      WHEN date_part('year', age(${on}, (u.birthdate)::date)) < 25 THEN '18-24'
      WHEN date_part('year', age(${on}, (u.birthdate)::date)) < 35 THEN '25-34'
      WHEN date_part('year', age(${on}, (u.birthdate)::date)) < 45 THEN '35-44'
      ELSE '45+' END
  ELSE 'unknown' END`;
};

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
  /** Prompt tokens served from provider prefix caches (subset of tokensIn) —
   *  audit C1's hit-rate metric; the cached share of input is the number the
   *  composer's stable-prefix split exists to raise. */
  tokensCached: number;
  /** Admin prompt-playground spend (usage_event.task = 'prompt_playground') —
   *  INCLUDED in costUsd/requests (it is real platform spend), broken out here
   *  so test cost is visibly marked rather than hidden inside the totals. */
  testRuns: number;
  testCostUsd: number;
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
      tcached: string;
      cost: string;
      test_runs: string;
      test_cost: string;
    }>(
      sql`SELECT count(DISTINCT user_id) AS active,
                 count(*) AS requests,
                 coalesce(sum(prompt_tokens),0) AS tin,
                 coalesce(sum(completion_tokens),0) AS tout,
                 coalesce(sum(cached_tokens),0) AS tcached,
                 coalesce(sum(cost_usd),0) AS cost,
                 count(*) FILTER (WHERE task = ${PLAYGROUND_USAGE_TASK}) AS test_runs,
                 coalesce(sum(cost_usd) FILTER (WHERE task = ${PLAYGROUND_USAGE_TASK}), 0) AS test_cost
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
    tokensCached: num(e?.tcached),
    costUsd: num(e?.cost),
    testRuns: num(e?.test_runs),
    testCostUsd: num(e?.test_cost),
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
    sql`SELECT count(*) FILTER (WHERE kind = ${USAGE_KIND_CHAT} AND completion_tokens > 0) AS turns,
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
               ${ageCase()} AS age_bucket,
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

// Rule 7: a failed query THROWS (to analytics/error.tsx, like every sibling
// read) — catching it into empty buckets rendered an outage as a real zero.
export async function chatRunStats(maxChats = 5000): Promise<ChatRunStats> {
  return bucketDurations(await chatRunDurations(null, maxChats));
}

/** Chat-run duration stats for ONE user (per-user Activity tab). */
export async function userChatRuns(userId: string): Promise<ChatRunStats> {
  return bucketDurations(await chatRunDurations(userId));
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
  /** The chat's humane SHORT ref — this row is rendered as a link (§10 A2). */
  chatRef: string;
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
    // `c.short_id`, not `usage_event.chat_id`: every row here is rendered as a
    // LINK to /admin/users/<ref>/chats/<ref> (§10 A2). The join also drops usage
    // whose chat is gone — there is no chat page to link such a row to.
    // CHAR_KEY's bare column names would be ambiguous against `chat`, which also
    // has a `character_id` — qualify to the usage row.
    sql`SELECT c.short_id AS "chatRef",
               max(coalesce(nullif(u.character_name, ''), u.character_id)) AS character,
               model,
               extract(epoch FROM min(u.created_at)) * 1000 AS first_at,
               count(*) AS requests
          FROM usage_event u
          JOIN chat c ON c.id = u.chat_id
         WHERE u.user_id = ${userId} AND u.model IS NOT NULL
         GROUP BY c.short_id, model`
  );
  const byChat = new Map<
    string,
    { character: string; models: { model: string; atMs: number }[]; req: number; lastAt: number }
  >();
  for (const r of rows) {
    const id = String(r.chatRef);
    const e = byChat.get(id) ?? { character: "—", models: [], req: 0, lastAt: 0 };
    const atMs = num(r.first_at);
    e.models.push({ model: String(r.model), atMs });
    e.req += num(r.requests);
    e.lastAt = Math.max(e.lastAt, atMs);
    if (r.character) e.character = String(r.character);
    byChat.set(id, e);
  }
  return [...byChat.entries()]
    .map(([chatRef, e]) => {
      const timeline = e.models.sort((a, b) => a.atMs - b.atMs);
      return {
        chatRef,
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
  /** The account's ADMIN ref (§10 A2). Null when the usage row's user is gone —
   *  the row still counts, it just isn't linkable. */
  userRef: string | null;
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
    // `u.short_id` rides along because this slice is rendered as a LINK to
    // /admin/users/<ref> — §10 A2's id, never the uuid the events key on.
    sql`SELECT user_id, u.short_id, u.email, count(*) AS requests, count(DISTINCT chat_id) AS sessions,
               coalesce(sum(total_tokens),0) AS tokens, extract(epoch FROM max(created_at)) * 1000 AS last_at
          FROM usage_event LEFT JOIN "user" u ON u.id = user_id
         WHERE ${where} GROUP BY user_id, u.short_id, u.email ORDER BY requests DESC LIMIT 15`
  );
  return rows.map((x) => ({
    userRef: x.short_id ? String(x.short_id) : null,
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
      sql`SELECT coalesce(nullif(u.gender,''),'unknown') AS gender, ${ageCase()} AS age_bucket,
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

/** Keyed by the chat's humane SHORT ref, not the uuid `usage_event` stores
 *  (§10 A2): the only consumer is the admin viewer, which addresses chats by
 *  ref. Re-keying HERE rather than at the page keeps one currency on the whole
 *  path — the alternative is a uuid→ref translation the compiler cannot check,
 *  because both are `string`. The inner join also drops usage rows whose chat
 *  is gone, which had no timeline to show anyway. */
export async function chatModelTimelines(userId: string, chatIds?: string[]): Promise<ModelTimeline> {
  // `chatIds` (uuids) narrows it to the chats a page shows — the admin chat
  // viewer reads one page / one transcript, never the whole history.
  if (chatIds?.length === 0) return {};
  const rows = await db
    .select({
      chatRef: chatTable.shortId,
      model: usageEvent.model,
      atMs: sql<number>`extract(epoch FROM ${usageEvent.createdAt}) * 1000`,
    })
    .from(usageEvent)
    .innerJoin(chatTable, eq(chatTable.id, usageEvent.chatId))
    .where(
      and(
        eq(usageEvent.userId, userId),
        chatIds ? inArray(usageEvent.chatId, chatIds) : undefined,
        isNotNull(usageEvent.model),
        eq(usageEvent.kind, USAGE_KIND_CHAT),
        // An EMPTY turn (2026-09-06: recorded so the host-health sweep can blame
        // a quiet host) produced no reply and is not a model switch.
        gt(usageEvent.completionTokens, 0)
      )
    )
    .orderBy(asc(usageEvent.chatId), asc(usageEvent.createdAt));
  const map: ModelTimeline = {};
  for (const r of rows) {
    (map[r.chatRef] ??= []).push({ model: r.model, atMs: num(r.atMs) });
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

// ── Image generation (community slice 2) ─────────────────────────────────────
// Three tables, each answering the ONE thing it can answer honestly:
//
//  • generated_image — demand. One row per SCREENED generation; a refused row is
//    KEPT (generate.ts §7, the abuse trail), so the refusal rate is exact here
//    and free. A provider failure never produces a row.
//  • wallet_ledger  — real money. settleTurn only runs on delivery; a refusal or
//    a failure releases the reserve and writes NOTHING. So the debits ARE what
//    was charged — never list-price × count.
//  • wallet_reserve — the failure signal. It's the only trace of a generation
//    that died before screening: `released` = refunded (refusal OR failure), so
//    failures ≈ released − refused. Only counts attempts that passed the wallet
//    gate; a rate-limit or insufficient-balance rejection never reserves.
//
// generated_image.created_at is bigint EPOCH MS, not a timestamptz, so the
// shared rangeSql (which binds Dates) can't be used on it. Compare the BARE
// column against ms integers rather than wrapping it in to_timestamp(): the
// wrapper would work, but it makes the predicate non-sargable, so the day
// someone adds an index on created_at it would be silently ignored — exactly
// the functional-index trap db:explain exists to catch (fragility rule 14).
// to_timestamp survives only in the daily bucket below, where it's a projection.
function rangeMsSql(r: Range, col: SQL = sql`created_at`): SQL {
  const parts: SQL[] = [];
  if (r.from) parts.push(sql`${col} >= ${r.from.getTime()}`);
  if (r.to) parts.push(sql`${col} < ${r.to.getTime()}`);
  return parts.length ? sql.join(parts, sql` AND `) : sql`true`;
}

export interface ImageStats {
  /** Every screened generation in range (delivered + refused). */
  total: number;
  /** Per screen verdict — the DB CHECK constrains these to IMAGE_SCREEN_VERDICTS. */
  byVerdict: { verdict: string; images: number }[];
  refused: number;
  /** total − refused: what a user actually received (and paid for). */
  delivered: number;
  /** Rooted in a persona rather than a character (avatar work — bucketed, not ranked). */
  personaImages: number;
  users: number;
}

export async function imageGenerationStats(r: Range): Promise<ImageStats> {
  // ROLLUP gives the per-verdict rows AND a grand-total row (verdict IS NULL) in
  // one pass — count(DISTINCT user_id) can't be summed from the groups.
  const { rows } = await db.execute<{
    verdict: string | null;
    images: string;
    persona: string;
    users: string;
  }>(
    sql`SELECT screen_verdict AS verdict,
               count(*) AS images,
               count(*) FILTER (WHERE persona_id IS NOT NULL) AS persona,
               count(DISTINCT user_id) AS users
          FROM generated_image WHERE ${rangeMsSql(r)}
         GROUP BY ROLLUP(screen_verdict)`
  );
  const totalRow = rows.find((x) => x.verdict == null);
  const byVerdict = rows
    .filter((x) => x.verdict != null)
    .map((x) => ({ verdict: String(x.verdict), images: num(x.images) }));
  const total = num(totalRow?.images);
  const refused = byVerdict.find((v) => v.verdict === "refuse")?.images ?? 0;
  return {
    total,
    byVerdict,
    refused,
    delivered: total - refused,
    personaImages: num(totalRow?.persona),
    users: num(totalRow?.users),
  };
}

/** Generations per day (all verdicts — this is demand, not delivery). */
export async function imageDailySeries(r: Range): Promise<{ day: string; images: number }[]> {
  const { rows } = await db.execute(
    sql`SELECT to_char(date_trunc('day', to_timestamp(created_at / 1000.0)), 'YYYY-MM-DD') AS day,
               count(*) AS images
          FROM generated_image WHERE ${rangeMsSql(r)}
         GROUP BY 1 ORDER BY 1`
  );
  return rows.map((x) => ({ day: String(x.day), images: num(x.images) }));
}

/** Requests per image model (every generation, refusals included). */
export async function imageModelCounts(r: Range): Promise<{ modelId: string; images: number }[]> {
  const { rows } = await db.execute(
    sql`SELECT model_id, count(*) AS images
          FROM generated_image WHERE ${rangeMsSql(r)}
         GROUP BY 1 ORDER BY images DESC`
  );
  return rows.map((x) => ({ modelId: String(x.model_id), images: num(x.images) }));
}

export interface ImageCharacterRow {
  character: string;
  images: number;
  users: number;
}

/**
 * Which characters draw the most image generation. The row roots in a lineage,
 * whose CURRENT card carries the name; grouped BY NAME so one character cloned
 * across users is one row — the same convention CHAR_KEY uses on the Characters
 * tab. Persona-rooted rows are excluded (they're the personaImages bucket).
 */
export async function topImageCharacters(r: Range, limit = 8): Promise<ImageCharacterRow[]> {
  const { rows } = await db.execute(
    sql`SELECT coalesce(nullif(cc.card->>'name', ''), gi.character_lineage_id) AS character,
               count(*) AS images,
               count(DISTINCT gi.user_id) AS users
          FROM generated_image gi
          LEFT JOIN character_lineage cl ON cl.id = gi.character_lineage_id
          LEFT JOIN character_card cc ON cc.card_id = cl.current_card_id
         WHERE ${rangeMsSql(r, sql`gi.created_at`)} AND gi.character_lineage_id IS NOT NULL
         GROUP BY 1 ORDER BY images DESC LIMIT ${limit}`
  );
  return rows.map((x) => ({
    character: String(x.character),
    images: num(x.images),
    users: num(x.users),
  }));
}

export interface ImageSpend {
  /** Total actually debited, µUSD. */
  totalMicro: number;
  debits: number;
  perModel: { modelId: string; micro: number; debits: number }[];
}

/** REAL spend — the settled ledger debits, not price × count. */
export async function imageSpend(r: Range): Promise<ImageSpend> {
  // ROLLUP again for the exact total. coalesce keeps a meta-less debit out of
  // the rollup's NULL total row (the writer always sets modelId; belt and braces).
  const { rows } = await db.execute<{ model_id: string | null; micro: string; debits: string }>(
    sql`SELECT coalesce(meta->>'modelId', '(unknown)') AS model_id,
               coalesce(sum(-amount_micro), 0) AS micro,
               count(*) AS debits
          FROM wallet_ledger
         WHERE kind = 'debit'
           AND meta->>'kind' = ${IMAGE_LEDGER_META_KIND}
           AND ${rangeSql(r)}
         GROUP BY ROLLUP(1)`
  );
  const totalRow = rows.find((x) => x.model_id == null);
  return {
    totalMicro: reqNum(totalRow?.micro ?? 0, "image spend micro"),
    debits: num(totalRow?.debits),
    perModel: rows
      .filter((x) => x.model_id != null)
      .map((x) => ({
        modelId: String(x.model_id),
        micro: reqNum(x.micro, "image spend micro"),
        debits: num(x.debits),
      })),
  };
}

/** Reserve outcomes for image generations — settled = charged, released = refunded. */
export async function imageReserveOutcomes(r: Range): Promise<{ status: string; count: number }[]> {
  const { rows } = await db.execute(
    sql`SELECT status, count(*) AS n
          FROM wallet_reserve
         WHERE model LIKE ${`${IMAGE_RESERVE_MODEL_PREFIX}%`} AND ${rangeSql(r)}
         GROUP BY 1`
  );
  return rows.map((x) => ({ status: String(x.status), count: num(x.n) }));
}

// ── Character builds (creator cast) ──────────────────────────────────────────
// Latency truth is the `creator_cast_member` ROW, not analytics_event: the row
// is durable, has no retention prune, survives a PostHog outage, and turns the
// whole tab into one table scan instead of a self-join on props->>'job_id'.
//   created_at → started_at  = queue wait (first lease)
//   created_at → ready_at    = the build's wall clock
//   sections->*->>'ms'       = per-stage wall clock (mergeSection stamps it)
// The job_* events carry the same end-to-end duration_ms for PostHog parity.

/** Build-scale duration buckets — minutes, not the hours `DURATION_BUCKETS` covers. */
const BUILD_BUCKETS: { label: string; maxMs: number }[] = [
  { label: "<30s", maxMs: 30_000 },
  { label: "30–60s", maxMs: 60_000 },
  { label: "1–2m", maxMs: 2 * 60_000 },
  { label: "2–5m", maxMs: 5 * 60_000 },
  { label: "5m+", maxMs: Infinity },
];

export interface BuildLatency {
  /** Builds that reached ready in range — the denominator for every percentile. */
  ready: number;
  p50Ms: number | null;
  p95Ms: number | null;
  /** created_at → started_at: how long a build sat before a runner leased it. */
  waitP50Ms: number | null;
  waitP95Ms: number | null;
  buckets: { label: string; count: number }[];
}

const EMPTY_LATENCY: BuildLatency = {
  ready: 0,
  p50Ms: null,
  p95Ms: null,
  waitP50Ms: null,
  waitP95Ms: null,
  buckets: BUILD_BUCKETS.map((b) => ({ label: b.label, count: 0 })),
};

/**
 * End-to-end build latency. Percentiles come back NULL on an empty range (and
 * `wait_*` is NULL on rows predating `started_at`) — kept as null rather than
 * coerced to 0, so "no data" never renders as "instant" (fragility rule 7).
 */
export async function buildLatencyStats(r: Range): Promise<BuildLatency> {
  try {
    const { rows } = await db.execute(
      sql`SELECT count(*) AS ready,
                 percentile_cont(0.5)  WITHIN GROUP (ORDER BY ready_at - created_at)::float8 AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY ready_at - created_at)::float8 AS p95,
                 percentile_cont(0.5)  WITHIN GROUP (ORDER BY started_at - created_at)::float8 AS wait_p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY started_at - created_at)::float8 AS wait_p95
            FROM creator_cast_member
           WHERE ready_at IS NOT NULL AND ${rangeMsSql(r)}`
    );
    const bucketed = await db.execute(
      sql`SELECT width_bucket(ready_at - created_at, ARRAY[${sql.join(
        BUILD_BUCKETS.slice(0, -1).map((b) => sql`${b.maxMs}::bigint`),
        sql`, `
      )}]) AS b, count(*) AS n
            FROM creator_cast_member
           WHERE ready_at IS NOT NULL AND ${rangeMsSql(r)}
           GROUP BY 1`
    );
    const counts = BUILD_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
    for (const x of bucketed.rows) {
      const bucket = counts[num(x.b)];
      if (bucket) bucket.count = num(x.n);
    }
    const row = rows[0];
    if (!row) return EMPTY_LATENCY;
    return {
      ready: num(row.ready),
      p50Ms: asNumOrNull(row.p50),
      p95Ms: asNumOrNull(row.p95),
      waitP50Ms: asNumOrNull(row.wait_p50),
      waitP95Ms: asNumOrNull(row.wait_p95),
      buckets: counts,
    };
  } catch {
    return EMPTY_LATENCY;
  }
}

export interface BuildStageRow {
  stage: CreatorBuildSection;
  label: string;
  done: number;
  failed: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

/**
 * Per-stage latency — the "which stage is slow" answer. `jsonb_each` fans the
 * sections map into one row per (build, stage); `ms` is only present on a
 * LANDED section, so the percentiles ignore stages still running.
 *
 * Ordered by CREATOR_BUILD_SECTIONS (the ONE pipeline order) rather than by the
 * query, so a stage with no rows yet still holds its place in the table.
 */
export async function buildStageLatency(r: Range): Promise<BuildStageRow[]> {
  let byStage = new Map<string, { done: number; failed: number; p50: number | null; p95: number | null }>();
  try {
    const { rows } = await db.execute(
      sql`SELECT k AS stage,
                 count(*) FILTER (WHERE v->>'state' = 'done')   AS done,
                 count(*) FILTER (WHERE v->>'state' = 'failed') AS failed,
                 percentile_cont(0.5)  WITHIN GROUP (ORDER BY (v->>'ms')::bigint)::float8 AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY (v->>'ms')::bigint)::float8 AS p95
            FROM creator_cast_member m, jsonb_each(m.sections) AS s(k, v)
           WHERE ${rangeMsSql(r, sql`m.created_at`)}
           GROUP BY 1`
    );
    byStage = new Map(
      rows.map((x) => [
        String(x.stage),
        { done: num(x.done), failed: num(x.failed), p50: asNumOrNull(x.p50), p95: asNumOrNull(x.p95) },
      ])
    );
  } catch {
    /* leave every stage empty rather than render a partial table */
  }
  return CREATOR_BUILD_SECTIONS.map((stage) => {
    const hit = byStage.get(stage);
    return {
      stage,
      label: CREATOR_STAGE_LABEL[stage],
      done: hit?.done ?? 0,
      failed: hit?.failed ?? 0,
      p50Ms: hit?.p50 ?? null,
      p95Ms: hit?.p95 ?? null,
    };
  });
}

export interface BuildOutcomes {
  total: number;
  /** status='ready', NOT ready_at IS NOT NULL — builds that finished before the
   *  timing columns shipped are still ready; they just aren't measured. The
   *  latency denominator (`BuildLatency.ready`) is the measured subset. */
  ready: number;
  /** charge='refunded' — the money side of "this build delivered nothing". */
  refunded: number;
  /** A draft with nothing queued and no ready flip: the runner gave up on it. */
  abandoned: number;
  /** Failed sections by their classified error code. */
  byError: { code: string; count: number }[];
}

const EMPTY_OUTCOMES: BuildOutcomes = { total: 0, ready: 0, refunded: 0, abandoned: 0, byError: [] };

export async function buildOutcomes(r: Range): Promise<BuildOutcomes> {
  try {
    const [totals, errors] = await Promise.all([
      db.execute(
        sql`SELECT count(*) AS total,
                   count(*) FILTER (WHERE status = 'ready')     AS ready,
                   count(*) FILTER (WHERE charge = 'refunded')  AS refunded,
                   count(*) FILTER (WHERE status = 'draft'
                                      AND next_attempt_at IS NULL) AS abandoned
              FROM creator_cast_member WHERE ${rangeMsSql(r)}`
      ),
      db.execute(
        sql`SELECT COALESCE(v->>'error', 'unknown') AS code, count(*) AS n
              FROM creator_cast_member m, jsonb_each(m.sections) AS s(k, v)
             WHERE v->>'state' = 'failed' AND ${rangeMsSql(r, sql`m.created_at`)}
             GROUP BY 1 ORDER BY n DESC`
      ),
    ]);
    const row = totals.rows[0];
    if (!row) return EMPTY_OUTCOMES;
    return {
      total: num(row.total),
      ready: num(row.ready),
      refunded: num(row.refunded),
      abandoned: num(row.abandoned),
      byError: errors.rows.map((x) => ({ code: String(x.code), count: num(x.n) })),
    };
  } catch {
    return EMPTY_OUTCOMES;
  }
}

/** Builds enqueued per day (every build, not just the ones that finished). */
export async function buildsDailySeries(r: Range): Promise<{ day: string; builds: number }[]> {
  const { rows } = await db.execute(
    sql`SELECT to_char(date_trunc('day', to_timestamp(created_at / 1000.0)), 'YYYY-MM-DD') AS day,
               count(*) AS builds
          FROM creator_cast_member WHERE ${rangeMsSql(r)}
         GROUP BY 1 ORDER BY 1`
  );
  return rows.map((x) => ({ day: String(x.day), builds: num(x.builds) }));
}
