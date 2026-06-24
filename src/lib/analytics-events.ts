// Behavioral event store (Phase 1 analytics). One row per product event
// (page_view, chat_started, character_opened, app_heartbeat, ...). Postgres is
// the source of truth so the admin dashboard renders these directly; PostHog
// still receives the same events client-side for ad-hoc exploration.
//
// Capture is best-effort: recordEvent NEVER throws (mirrors recordUsage). The
// table is created lazily + idempotently on first write.

import { randomUUID } from "crypto";
import { z } from "zod";
import { pgPool } from "./auth/db";
import { parseLenient } from "./validation";
import type { Range } from "./admin-analytics";

/** Allowlisted event names — the client POST endpoint rejects anything else. */
export const CLIENT_EVENTS = new Set(["page_view", "character_opened", "app_heartbeat"]);
/** Server-emitted events (not acceptable from the client endpoint). */
export const SERVER_EVENTS = new Set(["chat_started"]);

// Per-event props schemas, dispatched by event name (a discriminated union over
// `name`, which lives in its own column alongside `props`). `.passthrough()`
// tolerates extra keys; unknown event names have no schema and store props
// as-is. Validation is LENIENT (parseLenient) — telemetry must never throw on a
// hot path, so a malformed prop is logged and stored rather than dropped.
const EVENT_PROPS: Record<string, z.ZodType> = {
  page_view: z.object({}).passthrough(),
  app_heartbeat: z.object({}).passthrough(),
  character_opened: z
    .object({
      character_id: z.string(),
      character_name: z.string().optional(),
      chat_id: z.string().optional(),
    })
    .passthrough(),
  chat_started: z
    .object({
      mode: z.enum(["new", "resume"]).optional(),
      character_id: z.string().optional(),
      chat_id: z.string().optional(),
    })
    .passthrough(),
};

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS analytics_event (
    id       UUID        PRIMARY KEY,
    user_id  TEXT        NOT NULL,
    ts       TIMESTAMPTZ NOT NULL DEFAULT now(),
    name     TEXT        NOT NULL,
    path     TEXT,
    props    JSONB CONSTRAINT analytics_event_props_obj CHECK (props IS NULL OR jsonb_typeof(props) = 'object')
  )`;
const IDX_USER = `CREATE INDEX IF NOT EXISTS analytics_event_user_ts_idx ON analytics_event (user_id, ts DESC)`;
const IDX_NAME = `CREATE INDEX IF NOT EXISTS analytics_event_name_ts_idx ON analytics_event (name, ts DESC)`;

let ensurePromise: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pgPool.query(CREATE_TABLE);
      await pgPool.query(IDX_USER);
      await pgPool.query(IDX_NAME);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

export interface EventInput {
  userId: string;
  name: string;
  path?: string | null;
  props?: Record<string, unknown> | null;
}

/** Record one behavioral event. Best-effort, swallows every error. */
export async function recordEvent(e: EventInput): Promise<void> {
  try {
    await ensureTable();
    // Validate props against the event's schema (lenient — log + store on miss).
    const schema = EVENT_PROPS[e.name];
    const props = e.props && schema ? parseLenient(schema, e.props, `event:${e.name}`) : e.props;
    await pgPool.query(
      `INSERT INTO analytics_event (id, user_id, name, path, props)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        randomUUID(),
        e.userId,
        e.name.slice(0, 64),
        e.path ? e.path.slice(0, 256) : null,
        props ? JSON.stringify(props).slice(0, 4000) : null,
      ]
    );
  } catch (err) {
    console.warn("[analytics-event] recordEvent failed (swallowed):", err);
  }
}

const num = (v: unknown): number => Number(v ?? 0);

function rangeSql(params: unknown[], r: Range, col = "ts"): string {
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

// ── Queries for the dashboard ────────────────────────────────────────────────

export interface BehavioralOverview {
  visitors: number; // distinct users with a page_view in range
  pageViews: number;
  events: number;
  hasData: boolean;
}

export async function behavioralOverview(r: Range): Promise<BehavioralOverview> {
  await ensureTable();
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query<{
    visitors: string;
    pageviews: string;
    events: string;
  }>(
    `SELECT count(DISTINCT user_id) FILTER (WHERE name = 'page_view') AS visitors,
            count(*) FILTER (WHERE name = 'page_view') AS pageviews,
            count(*) AS events
       FROM analytics_event WHERE ${where}`,
    params
  );
  const x = rows[0];
  return {
    visitors: num(x?.visitors),
    pageViews: num(x?.pageviews),
    events: num(x?.events),
    hasData: num(x?.events) > 0,
  };
}

export async function topPages(r: Range, limit = 12): Promise<{ path: string; views: number; visitors: number }[]> {
  await ensureTable();
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  params.push(limit);
  const { rows } = await pgPool.query(
    `SELECT coalesce(path, '(unknown)') AS path,
            count(*) AS views,
            count(DISTINCT user_id) AS visitors
       FROM analytics_event
      WHERE ${where} AND name = 'page_view'
      GROUP BY 1 ORDER BY views DESC LIMIT $${params.length}`,
    params
  );
  return rows.map((x) => ({ path: String(x.path), views: num(x.views), visitors: num(x.visitors) }));
}

export async function resumeVsNew(r: Range): Promise<{ mode: string; count: number }[]> {
  await ensureTable();
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query(
    `SELECT coalesce(props->>'mode', 'unknown') AS mode, count(*) AS count
       FROM analytics_event
      WHERE ${where} AND name = 'chat_started'
      GROUP BY 1 ORDER BY count DESC`,
    params
  );
  return rows.map((x) => ({ mode: String(x.mode), count: num(x.count) }));
}

export interface OpenStats {
  characterOpens: number;
  distinctCharacters: number;
  chatsStarted: number;
}

export async function openStats(r: Range): Promise<OpenStats> {
  await ensureTable();
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query<{
    opens: string;
    chars: string;
    starts: string;
  }>(
    `SELECT count(*) FILTER (WHERE name = 'character_opened') AS opens,
            count(DISTINCT props->>'character_id') FILTER (WHERE name = 'character_opened') AS chars,
            count(*) FILTER (WHERE name = 'chat_started') AS starts
       FROM analytics_event WHERE ${where}`,
    params
  );
  const x = rows[0];
  return {
    characterOpens: num(x?.opens),
    distinctCharacters: num(x?.chars),
    chatsStarted: num(x?.starts),
  };
}

// ── Per-user (Activity tab) ───────────────────────────────────────────────────

export interface UserBehavior {
  pageViews: number;
  characterOpens: number;
  distinctCharacters: number;
  chatsStarted: number;
  resumeCount: number;
  newCount: number;
  topPages: { path: string; views: number }[];
  visitsByDay: { day: string; visits: number }[];
  hasData: boolean;
}

export async function userBehavior(userId: string, r: Range): Promise<UserBehavior> {
  await ensureTable();
  const cp: unknown[] = [userId];
  const cw = `user_id = $1 AND ${rangeSql(cp, r)}`;
  const [counts, pages, byDay] = await Promise.all([
    pgPool.query<{
      pv: string;
      co: string;
      dc: string;
      cs: string;
      rc: string;
      nc: string;
    }>(
      `SELECT count(*) FILTER (WHERE name='page_view') AS pv,
              count(*) FILTER (WHERE name='character_opened') AS co,
              count(DISTINCT props->>'character_id') FILTER (WHERE name='character_opened') AS dc,
              count(*) FILTER (WHERE name='chat_started') AS cs,
              count(*) FILTER (WHERE name='chat_started' AND props->>'mode'='resume') AS rc,
              count(*) FILTER (WHERE name='chat_started' AND props->>'mode'='new') AS nc
         FROM analytics_event WHERE ${cw}`,
      cp
    ),
    (async () => {
      const p: unknown[] = [userId];
      const w = `user_id = $1 AND name='page_view' AND ${rangeSql(p, r)}`;
      return pgPool.query(
        `SELECT coalesce(path,'(unknown)') AS path, count(*) AS views
           FROM analytics_event WHERE ${w} GROUP BY 1 ORDER BY views DESC LIMIT 8`,
        p
      );
    })(),
    (async () => {
      const p: unknown[] = [userId];
      const w = `user_id = $1 AND name='page_view' AND ${rangeSql(p, r)}`;
      return pgPool.query(
        `SELECT to_char(date_trunc('day', ts),'YYYY-MM-DD') AS day, count(*) AS visits
           FROM analytics_event WHERE ${w} GROUP BY 1 ORDER BY 1`,
        p
      );
    })(),
  ]);
  const c = counts.rows[0];
  return {
    pageViews: num(c?.pv),
    characterOpens: num(c?.co),
    distinctCharacters: num(c?.dc),
    chatsStarted: num(c?.cs),
    resumeCount: num(c?.rc),
    newCount: num(c?.nc),
    topPages: pages.rows.map((x) => ({ path: String(x.path), views: num(x.views) })),
    visitsByDay: byDay.rows.map((x) => ({ day: String(x.day), visits: num(x.visits) })),
    hasData: num(c?.pv) > 0 || num(c?.cs) > 0 || num(c?.co) > 0,
  };
}

export interface SessionStats {
  sessions: number;
  totalMs: number;
  avgMs: number;
  activeDays: number;
  lastAt: string | null;
}

/**
 * Group a user's events into sessions by a 30-minute inactivity gap, from the
 * page_view + app_heartbeat stream. Session duration = span between first and
 * last event in the session (single-event sessions are ~0). Gives real session
 * count, average length, total active time, and distinct active days.
 */
export async function sessionize(
  userId: string,
  r: Range,
  gapMs = 30 * 60_000
): Promise<SessionStats> {
  await ensureTable();
  const params: unknown[] = [userId];
  const where = `user_id = $1 AND name IN ('page_view','app_heartbeat') AND ${rangeSql(params, r)}`;
  const { rows } = await pgPool.query<{ ts: Date }>(
    `SELECT ts FROM analytics_event WHERE ${where} ORDER BY ts ASC`,
    params
  );
  if (rows.length === 0) return { sessions: 0, totalMs: 0, avgMs: 0, activeDays: 0, lastAt: null };
  const times = rows.map((x) => new Date(x.ts).getTime());
  const days = new Set<string>();
  let sessions = 1;
  let start = times[0];
  let prev = times[0];
  let total = 0;
  for (const t of times) {
    days.add(new Date(t).toISOString().slice(0, 10));
    if (t - prev > gapMs) {
      total += prev - start;
      sessions++;
      start = t;
    }
    prev = t;
  }
  total += prev - start;
  return {
    sessions,
    totalMs: total,
    avgMs: total / sessions,
    activeDays: days.size,
    lastAt: new Date(times[times.length - 1]).toISOString(),
  };
}

export async function visitorsPerDay(r: Range): Promise<{ day: string; visitors: number }[]> {
  await ensureTable();
  const params: unknown[] = [];
  const where = rangeSql(params, r);
  const { rows } = await pgPool.query(
    `SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD') AS day,
            count(DISTINCT user_id) AS visitors
       FROM analytics_event
      WHERE ${where} AND name = 'page_view'
      GROUP BY 1 ORDER BY 1`,
    params
  );
  return rows.map((x) => ({ day: String(x.day), visitors: num(x.visitors) }));
}
