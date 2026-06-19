// Admin analytics queries (Phase 0: content/business metrics) over Postgres.
// Source of truth is usage_event (one row per inference) joined with the user
// table for demographics. Characters group by coalesce(character_name,
// character_id): new rows carry the denormalized name (see usage-log.ts), older
// rows fall back to the id. Everything is admin-only (callers are gated) and
// read-only.

import { promises as fs } from "fs";
import { pgPool } from "./auth/db";
import { listAllChatsForExport, lastActivityAt } from "./chats";
import { USERS_ROOT_DIR } from "./user-paths";

export interface Range {
  from: Date | null;
  to: Date | null;
}

const num = (v: unknown): number => Number(v ?? 0);

/** Append created_at range clauses, pushing params; returns the SQL fragment. */
function rangeSql(params: unknown[], r: Range, col = "created_at"): string {
  const parts: string[] = [];
  if (r.from) {
    params.push(r.from);
    parts.push(`${col} >= $${params.length}`);
  }
  if (r.to) {
    params.push(r.to);
    parts.push(`${col} < $${params.length}`);
  }
  return parts.length ? parts.join(" AND ") : "true";
}

const CHAR_KEY = `coalesce(nullif(character_name, ''), character_id)`;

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
  const usageParams: unknown[] = [];
  const where = rangeSql(usageParams, r);
  const [userAgg, usageAgg] = await Promise.all([
    pgPool.query<{ users: string; chats: string; messages: string }>(
      `SELECT count(*) AS users,
              coalesce(sum("chatCount"),0) AS chats,
              coalesce(sum("messageCount"),0) AS messages
         FROM "user"`
    ),
    pgPool.query<{
      active: string;
      requests: string;
      tin: string;
      tout: string;
      cost: string;
    }>(
      `SELECT count(DISTINCT user_id) AS active,
              count(*) AS requests,
              coalesce(sum(prompt_tokens),0) AS tin,
              coalesce(sum(completion_tokens),0) AS tout,
              coalesce(sum(cost_usd),0) AS cost
         FROM usage_event WHERE ${where}`,
      usageParams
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
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  params.push(limit);
  const { rows } = await pgPool.query(
    `SELECT ${CHAR_KEY} AS character,
            count(*) AS requests,
            count(DISTINCT user_id) AS users,
            coalesce(sum(total_tokens),0) AS tokens
       FROM usage_event
      WHERE ${where} AND character_id IS NOT NULL
      GROUP BY 1
      ORDER BY requests DESC
      LIMIT $${params.length}`,
    params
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
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query(
    `SELECT model,
            count(*) AS requests,
            coalesce(sum(total_tokens),0) AS tokens,
            coalesce(sum(cost_usd),0) AS cost
       FROM usage_event WHERE ${where}
      GROUP BY model ORDER BY requests DESC`,
    params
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
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query(
    `SELECT ${CHAR_KEY} AS character, model, count(*) AS requests
       FROM usage_event
      WHERE ${where} AND character_id IS NOT NULL
      GROUP BY 1, 2`,
    params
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
  const { rows } = await pgPool.query(
    `SELECT model, count(*) AS requests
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
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query(
    `SELECT chat_id,
            max(${CHAR_KEY}) AS character,
            count(DISTINCT model) AS models,
            array_agg(DISTINCT model) AS model_list
       FROM usage_event
      WHERE ${where} AND chat_id IS NOT NULL
      GROUP BY chat_id`,
    params
  );
  const withSwitch = rows.filter((x) => num(x.models) > 1);
  return {
    chatsWithSwitch: withSwitch.length,
    totalChats: rows.length,
    sample: withSwitch.slice(0, sampleLimit).map((x) => ({
      character: x.character ? String(x.character) : "—",
      models: (x.model_list as string[]) ?? [],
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
  const params: unknown[] = [];
  const where = rangeSql(params, r, "ue.created_at");
  const ageExpr = `
    CASE
      WHEN u.birthdate ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        CASE
          WHEN date_part('year', age((u.birthdate)::date)) < 18 THEN '<18'
          WHEN date_part('year', age((u.birthdate)::date)) < 25 THEN '18-24'
          WHEN date_part('year', age((u.birthdate)::date)) < 35 THEN '25-34'
          WHEN date_part('year', age((u.birthdate)::date)) < 45 THEN '35-44'
          ELSE '45+'
        END
      ELSE 'unknown'
    END`;
  const { rows } = await pgPool.query(
    `SELECT ${CHAR_KEY} AS character,
            coalesce(nullif(u.gender, ''), 'unknown') AS gender,
            ${ageExpr} AS age_bucket,
            count(DISTINCT ue.user_id) AS users
       FROM usage_event ue
       JOIN "user" u ON u.id = ue.user_id
      WHERE ${where} AND ue.character_id IS NOT NULL
      GROUP BY 1, 2, 3`,
    params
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
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query(
    `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
            coalesce(sum(prompt_tokens),0) AS tin,
            coalesce(sum(completion_tokens),0) AS tout,
            coalesce(sum(cost_usd),0) AS cost,
            count(*) AS requests,
            count(DISTINCT user_id) AS active
       FROM usage_event WHERE ${where}
      GROUP BY 1 ORDER BY 1`,
    params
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

function durationsOf(chats: Awaited<ReturnType<typeof listAllChatsForExport>>): number[] {
  const out: number[] = [];
  for (const c of chats) {
    if (c.deleted || c.messages.length < 2) continue;
    const d = lastActivityAt(c) - c.messages[0].at;
    if (d > 0) out.push(d);
  }
  return out;
}

function bucketDurations(durations: number[]): ChatRunStats {
  const counts = DURATION_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  for (const d of durations) {
    const i = DURATION_BUCKETS.findIndex((b) => d < b.maxMs);
    counts[i === -1 ? counts.length - 1 : i].count++;
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const avg = durations.length ? durations.reduce((s, d) => s + d, 0) / durations.length : 0;
  return { count: durations.length, avgMs: avg, medianMs: median, buckets: counts };
}

export async function chatRunStats(maxChats = 5000): Promise<ChatRunStats> {
  let userDirs: string[];
  try {
    userDirs = await fs.readdir(USERS_ROOT_DIR);
  } catch {
    return bucketDurations([]);
  }
  const durations: number[] = [];
  for (const id of userDirs) {
    if (durations.length >= maxChats) break;
    try {
      durations.push(...durationsOf(await listAllChatsForExport(id)));
    } catch {
      /* non-user dir */
    }
  }
  return bucketDurations(durations);
}

/** Chat-run duration stats for ONE user (per-user Activity tab). */
export async function userChatRuns(userId: string): Promise<ChatRunStats> {
  try {
    return bucketDurations(durationsOf(await listAllChatsForExport(userId)));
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
    pgPool.query<{ model: string }>(
      `SELECT model FROM usage_event WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [userId]
    ),
    pgPool.query(
      `SELECT model, count(*) AS requests, coalesce(sum(total_tokens),0) AS tokens,
              coalesce(sum(cost_usd),0) AS cost
         FROM usage_event WHERE user_id = $1 GROUP BY model ORDER BY requests DESC`,
      [userId]
    ),
  ]);
  return {
    initial: first.rows[0]?.model ?? null,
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
  const params: unknown[] = [userId];
  const where = `user_id = $1 AND chat_id IS NOT NULL AND ${rangeSql(params, r)}`;
  const { rows } = await pgPool.query(
    `SELECT chat_id, max(${CHAR_KEY}) AS character,
            count(DISTINCT model) AS models, array_agg(DISTINCT model) AS model_list
       FROM usage_event WHERE ${where} GROUP BY chat_id`,
    params
  );
  const sw = rows.filter((x) => num(x.models) > 1);
  return {
    chatsWithSwitch: sw.length,
    totalChats: rows.length,
    sample: sw.slice(0, 8).map((x) => ({
      character: x.character ? String(x.character) : "—",
      models: (x.model_list as string[]) ?? [],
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
  const { rows } = await pgPool.query(
    `SELECT chat_id AS "chatId",
            max(${CHAR_KEY}) AS character,
            model,
            extract(epoch FROM min(created_at)) * 1000 AS first_at,
            count(*) AS requests
       FROM usage_event
      WHERE user_id = $1 AND chat_id IS NOT NULL AND model IS NOT NULL
      GROUP BY chat_id, model`,
    [userId]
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

const CHAR_SORT: Record<string, string> = {
  requests: "requests",
  sessions: "sessions",
  users: "users",
  tokens: "tokens",
  name: `lower(${CHAR_KEY})`,
};

export async function characterList(
  r: Range,
  opts: { q: string; sort: string; dir: "asc" | "desc"; limit: number; offset: number }
): Promise<ListResult<CharacterRow>> {
  const sortCol = CHAR_SORT[opts.sort] ?? "requests";
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  const params: unknown[] = [];
  let where = `${rangeSql(params, r)} AND character_id IS NOT NULL`;
  if (opts.q) {
    params.push(likeEsc(opts.q));
    where += ` AND ${CHAR_KEY} ILIKE $${params.length}`;
  }
  const base = `FROM usage_event WHERE ${where} GROUP BY ${CHAR_KEY}`;
  const totalRes = await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM (SELECT 1 ${base}) t`, params);
  const { rows } = await pgPool.query(
    `SELECT ${CHAR_KEY} AS character, count(*) AS requests, count(DISTINCT user_id) AS users,
            count(DISTINCT chat_id) AS sessions, coalesce(sum(total_tokens),0) AS tokens
       ${base} ORDER BY ${sortCol} ${dir} NULLS LAST, ${CHAR_KEY} ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, opts.limit, opts.offset]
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

const MODEL_SORT: Record<string, string> = {
  requests: "requests",
  tokens: "tokens",
  cost: "cost",
  users: "users",
  name: "model",
};

export interface ModelListRow extends ModelRow {
  users: number;
}

export async function modelList(
  r: Range,
  opts: { q: string; sort: string; dir: "asc" | "desc"; limit: number; offset: number }
): Promise<ListResult<ModelListRow>> {
  const sortCol = MODEL_SORT[opts.sort] ?? "requests";
  const dir = opts.dir === "asc" ? "ASC" : "DESC";
  const params: unknown[] = [];
  let where = rangeSql(params, r);
  if (opts.q) {
    params.push(likeEsc(opts.q));
    where += ` AND model ILIKE $${params.length}`;
  }
  const base = `FROM usage_event WHERE ${where} GROUP BY model`;
  const totalRes = await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM (SELECT 1 ${base}) t`, params);
  const { rows } = await pgPool.query(
    `SELECT model, count(*) AS requests, coalesce(sum(total_tokens),0) AS tokens,
            coalesce(sum(cost_usd),0) AS cost, count(DISTINCT user_id) AS users
       ${base} ORDER BY ${sortCol} ${dir} NULLS LAST, model ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, opts.limit, opts.offset]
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

const AGE_CASE = `
  CASE WHEN u.birthdate ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    CASE
      WHEN date_part('year', age((u.birthdate)::date)) < 18 THEN '<18'
      WHEN date_part('year', age((u.birthdate)::date)) < 25 THEN '18-24'
      WHEN date_part('year', age((u.birthdate)::date)) < 35 THEN '25-34'
      WHEN date_part('year', age((u.birthdate)::date)) < 45 THEN '35-44'
      ELSE '45+' END
  ELSE 'unknown' END`;

export async function characterDetail(r: Range, key: string): Promise<CharacterDetail | null> {
  const baseParams: unknown[] = [key];
  const where = `${CHAR_KEY} = $1 AND ${rangeSql(baseParams, r)}`;
  const [summary, models, audience, topUsers, daily] = await Promise.all([
    pgPool.query(
      `SELECT count(*) AS requests, count(DISTINCT user_id) AS users,
              count(DISTINCT chat_id) AS sessions,
              coalesce(sum(total_tokens),0) AS tokens, coalesce(sum(cost_usd),0) AS cost
         FROM usage_event WHERE ${where}`,
      baseParams
    ),
    pgPool.query(
      `SELECT model, count(*) AS requests, coalesce(sum(total_tokens),0) AS tokens,
              coalesce(sum(cost_usd),0) AS cost
         FROM usage_event WHERE ${where} GROUP BY model ORDER BY requests DESC`,
      baseParams
    ),
    // character_name/character_id/created_at live only in usage_event and
    // gender/birthdate/email only in "user", so bare names stay unambiguous
    // after the join — the shared `where`/`baseParams` work as-is.
    pgPool.query(
      `SELECT coalesce(nullif(u.gender,''),'unknown') AS gender, ${AGE_CASE} AS age_bucket,
              count(DISTINCT user_id) AS users
         FROM usage_event JOIN "user" u ON u.id = user_id
        WHERE ${where} GROUP BY 1, 2`,
      baseParams
    ),
    pgPool.query(
      `SELECT user_id, u.email, count(*) AS requests, count(DISTINCT chat_id) AS sessions,
              coalesce(sum(total_tokens),0) AS tokens, extract(epoch FROM max(created_at)) * 1000 AS last_at
         FROM usage_event LEFT JOIN "user" u ON u.id = user_id
        WHERE ${where} GROUP BY user_id, u.email ORDER BY requests DESC LIMIT 15`,
      baseParams
    ),
    pgPool.query(
      `SELECT to_char(date_trunc('day', created_at),'YYYY-MM-DD') AS day, count(*) AS requests
         FROM usage_event WHERE ${where} GROUP BY 1 ORDER BY 1`,
      baseParams
    ),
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
    topUsers: topUsers.rows.map((x) => ({ userId: String(x.user_id), email: x.email ? String(x.email) : null, requests: num(x.requests), sessions: num(x.sessions), tokens: num(x.tokens), lastAtMs: num(x.last_at) })),
    daily: daily.rows.map((x) => ({ day: String(x.day), requests: num(x.requests) })),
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
  const p: unknown[] = [model];
  const where = `model = $1 AND ${rangeSql(p, r)}`;
  const [summary, chars, topUsers, daily] = await Promise.all([
    pgPool.query(
      `SELECT count(*) AS requests, count(DISTINCT user_id) AS users,
              count(DISTINCT ${CHAR_KEY}) AS characters,
              coalesce(sum(total_tokens),0) AS tokens, coalesce(sum(cost_usd),0) AS cost
         FROM usage_event WHERE ${where}`,
      p
    ),
    pgPool.query(
      `SELECT ${CHAR_KEY} AS character, count(*) AS requests, count(DISTINCT user_id) AS users,
              coalesce(sum(total_tokens),0) AS tokens
         FROM usage_event WHERE ${where} AND character_id IS NOT NULL
        GROUP BY 1 ORDER BY requests DESC LIMIT 15`,
      p
    ),
    pgPool.query(
      `SELECT user_id, u.email, count(*) AS requests, count(DISTINCT chat_id) AS sessions,
              coalesce(sum(total_tokens),0) AS tokens, extract(epoch FROM max(created_at)) * 1000 AS last_at
         FROM usage_event LEFT JOIN "user" u ON u.id = user_id
        WHERE ${where} GROUP BY user_id, u.email ORDER BY requests DESC LIMIT 15`,
      p
    ),
    pgPool.query(
      `SELECT to_char(date_trunc('day', created_at),'YYYY-MM-DD') AS day, count(*) AS requests
         FROM usage_event WHERE ${where} GROUP BY 1 ORDER BY 1`,
      p
    ),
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
    topUsers: topUsers.rows.map((x) => ({ userId: String(x.user_id), email: x.email ? String(x.email) : null, requests: num(x.requests), sessions: num(x.sessions), tokens: num(x.tokens), lastAtMs: num(x.last_at) })),
    daily: daily.rows.map((x) => ({ day: String(x.day), requests: num(x.requests) })),
  };
}

// Per-chat model timeline for the admin chat viewer: the ordered (model,
// timestamp) sequence of CHAT inferences (kind='chat' only — the summariser runs
// on its own model and must not look like a switch). Keyed by chat_id so the
// viewer can mark, inline, where the model changed and for how long.
export type ModelTimeline = Record<string, { model: string; atMs: number }[]>;

export async function chatModelTimelines(userId: string): Promise<ModelTimeline> {
  const { rows } = await pgPool.query(
    `SELECT chat_id, model, extract(epoch FROM created_at) * 1000 AS at
       FROM usage_event
      WHERE user_id = $1 AND chat_id IS NOT NULL AND model IS NOT NULL AND kind = 'chat'
      ORDER BY chat_id, created_at ASC`,
    [userId]
  );
  const map: ModelTimeline = {};
  for (const r of rows) {
    (map[String(r.chat_id)] ??= []).push({ model: String(r.model), atMs: num(r.at) });
  }
  return map;
}

/** Which characters THIS user interacts with most (by inferences). */
export async function userTopCharacters(userId: string, r: Range, limit = 8): Promise<CharacterRow[]> {
  const params: unknown[] = [userId];
  const where = `user_id = $1 AND character_id IS NOT NULL AND ${rangeSql(params, r)}`;
  params.push(limit);
  const { rows } = await pgPool.query(
    `SELECT ${CHAR_KEY} AS character, count(*) AS requests,
            coalesce(sum(total_tokens),0) AS tokens
       FROM usage_event WHERE ${where}
      GROUP BY 1 ORDER BY requests DESC LIMIT $${params.length}`,
    params
  );
  return rows.map((x) => ({
    character: String(x.character),
    requests: num(x.requests),
    users: 1,
    tokens: num(x.tokens),
  }));
}
