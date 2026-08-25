// Behavioral event store (Phase 1 analytics). One row per product event
// (page_view, chat_started, character_opened, app_heartbeat, ...). Postgres is
// the source of truth so the admin dashboard renders these directly; PostHog
// still receives the same events client-side for ad-hoc exploration.
//
// Capture is best-effort: recordEvent NEVER throws (mirrors recordUsage). The
// table is created lazily + idempotently on first write.

import { randomUUID } from "crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { parseLenient } from "@/lib/validation";
import { reportError } from "@/lib/report-error";
// rangeSql is shared, not re-implemented (fragility rule 3). analytics_event's
// timestamp column is `ts`, so every call passes it explicitly.
import { rangeSql, type Range } from "@/lib/analytics/admin-analytics";
import { PROMPT_FUNNEL_EVENTS } from "@/lib/analytics/prompt-funnel-events";
import { JOB_LIFECYCLE_EVENTS, jobEventProps } from "@/lib/analytics/job-events";
import { DISCOVER_SEARCH_EVENT, normalizeSearchTerm } from "@/lib/analytics/search-events";
import { IMAGE_SCREEN_VERDICTS } from "@/lib/community/types";

/** Allowlisted event names — the client POST endpoint rejects anything else. */
export const CLIENT_EVENTS = new Set([
  "page_view",
  "character_opened",
  "app_heartbeat",
  // Activation-funnel events fired from the chat composer (chat-panel.tsx +
  // the streaming hook). `message_sent` is a dispatch/attempt (not success);
  // a following `message_send_failed` for the same chat_id marks the failure,
  // so success rate = message_sent − message_send_failed. `composer_focused`
  // is the engagement signal (deduped once per chat mount client-side).
  "message_sent",
  "message_send_failed",
  "composer_focused",
  // Prompt-task feature-adoption funnel (R22), fired from generate-wand.tsx.
  // Names derive from ONE source (prompt-funnel-events.ts) so the allowlist, the
  // emitter, and the dashboard query can't drift apart (fragility rule 5).
  ...PROMPT_FUNNEL_EVENTS,
  // The ONE client-emittable job-lifecycle event: an explicit user cancel
  // (import panel etc.). The other four job_* phases are server-emitted only
  // (job-lifecycle.ts) and deliberately NOT client-forgeable.
  "job_canceled",
  // Discover search (rollup-only in PG — see recordEvent's branch).
  DISCOVER_SEARCH_EVENT,
]);

// Per-event props schemas, dispatched by event name (a discriminated union over
// `name`, which lives in its own column alongside `props`). `z.looseObject`
// tolerates extra keys; unknown event names have no schema and store props
// as-is. Validation is LENIENT (parseLenient) — telemetry must never throw on a
// hot path, so a malformed prop is logged and stored rather than dropped.
// Exported for the drift-guard test (every job_* name must have a schema).
export const EVENT_PROPS: Record<string, z.ZodType> = {
  page_view: z.looseObject({}),
  app_heartbeat: z.looseObject({}),
  character_opened: z.looseObject({
    character_id: z.string(),
    character_name: z.string().optional(),
    chat_id: z.string().optional(),
  }),
  chat_started: z.looseObject({
    mode: z.enum(["new", "resume"]).optional(),
    character_id: z.string().optional(),
    chat_id: z.string().optional(),
  }),
  // Activation funnel (client-emitted from the chat composer). Props are
  // metadata only — never message text or any user content. `character_id` is
  // the lineage id (matches character_opened, so the funnel joins).
  message_sent: z.looseObject({
    character_id: z.string().optional(),
    card_id: z.string().optional(),
    chat_id: z.string().optional(),
    // The key activation moment: the first user-role message in the chat.
    is_first_user_message: z.boolean().optional(),
    message_count: z.number().optional(),
  }),
  message_send_failed: z.looseObject({
    character_id: z.string().optional(),
    chat_id: z.string().optional(),
    // Server error code passed through (e.g. "no_key"), or "network" for a
    // transport failure with no response. See sendFailureReason() in
    // chat-message.ts — the single source of this mapping.
    reason: z.string().optional(),
    http_status: z.number().nullish(),
  }),
  composer_focused: z.looseObject({
    character_id: z.string().optional(),
    chat_id: z.string().optional(),
  }),
  // Prompt-task funnel (R22). Props are metadata ONLY — the task name, never the
  // generated text or any user content (that lives, access-logged, in the run log).
  // Every stage shares one props shape, keyed off the SAME PROMPT_FUNNEL_EVENTS list
  // the allowlist above and the dashboard query use — so a new stage is one edit.
  ...Object.fromEntries(
    PROMPT_FUNNEL_EVENTS.map((n) => [n, z.looseObject({ task: z.string().optional() })])
  ),
  // Discover search — the deliberate user-content exception (public search box
  // only). Raw rows never land in analytics_event; see the recordEvent branch.
  [DISCOVER_SEARCH_EVENT]: z.looseObject({ term: z.string() }),
  // Job lifecycle (Layer 3) — five names, ONE shared props shape, all declared
  // in job-events.ts (kind/reason are closed enums there). Server-emitted via
  // emitJobEvent (job-lifecycle.ts); only job_canceled is client-allowlisted.
  ...Object.fromEntries(JOB_LIFECYCLE_EVENTS.map((n) => [n, jobEventProps])),
  // Concern 6 / gap-8 — one row per memory-extraction ATTEMPT, emitted server-side
  // from entity-extraction.ts (never client-facing, so NOT in CLIENT_EVENTS). This
  // is where structured-adoption % and content_filter rate live, because a detected
  // refusal is deliberately never billed/recorded in usage_event (§7): the billing
  // log can't see it, but this behavioral row can. `outcome`/`reason` mirror the
  // tri-state; `path` = which extractor path ran; `combined` = the shared pass.
  memory_extraction: z.looseObject({
    outcome: z.enum(["extracted", "empty", "failed"]),
    // "hard_error" = the call THREW (network / provider 4xx-5xx / over-context)
    // rather than returning a classifiable response — previously invisible here.
    reason: z.enum(["refusal", "truncation", "drift", "hard_error"]).nullish(),
    // The upstream-error classification for a hard_error (context_overflow, …).
    code: z.string().optional(),
    // Absent on hard errors (no call path produced a result).
    path: z.enum(["structured", "free_text"]).optional(),
    source: z.string().optional(),
    escalated: z.boolean().optional(),
    combined: z.boolean().optional(),
    // Wall time of the extraction call — extraction latency observability.
    durationMs: z.number().optional(),
  }),
  // One row per COMPLETED memory backfill ("Build memory") with whole-job wall
  // time (enqueue → done, spanning leases + backoff) — how long a user actually
  // waited. Emitted server-side by the job runner.
  memory_backfill_done: z.looseObject({
    chat_id: z.string(),
    wall_ms: z.number(),
    messages: z.number().optional(),
    attempts: z.number().optional(),
  }),
  // Community slice 2b — one row per image generation that produced a screen
  // verdict, emitted server-side from lib/images/generate.ts (never client-
  // facing, so NOT in CLIENT_EVENTS). Funnels only — billing truth is the
  // wallet ledger. Props are metadata, never the prompt or any user content.
  image_generated: z.looseObject({
    model_id: z.string().optional(),
    verdict: z.enum(IMAGE_SCREEN_VERDICTS).optional(),
    explicit: z.boolean().optional(),
    latency_ms: z.number().optional(),
    // Join keys (Layer 3): tie an image row to its parent flow/subject so the
    // abandonment inference can join client + server events on the same ids.
    character_id: z.string().optional(),
    session_id: z.string().optional(),
    flow: z.string().optional(),
  }),
  // The other half of image_generated: a generation that delivered NOTHING.
  // Images have no run log of their own (unlike llm_task_run), so this row is
  // the durable record — without it a failing image model is visible only as
  // ABSENT successes, which reads identically to nobody using the feature.
  // `stage` says which step died (provider / storage / screen / DB write).
  image_generation_failed: z.looseObject({
    model_id: z.string().optional(),
    stage: z.enum(["generate", "store", "screen", "record"]).optional(),
    code: z.enum(["timeout", "failed"]).optional(),
    latency_ms: z.number().optional(),
    // Join keys — same trio as image_generated.
    character_id: z.string().optional(),
    session_id: z.string().optional(),
    flow: z.string().optional(),
  }),
};

export interface EventInput {
  userId: string;
  name: string;
  path?: string | null;
  props?: Record<string, unknown> | null;
}

// Sink-failure reporting (sweep #14). recordEvent is best-effort and must never
// throw, but "best-effort" was swallowing every failure into console.warn: a
// persistent analytics_event write problem (bad JSONB, pool exhaustion) was
// invisible to the error backend while the R22 funnel quietly under-reported.
// It is also the highest-frequency call in the app, so it cannot report every
// failure — a broken sink would flood Sentry with one event per request.
// report-error has no dedup of its own, so throttle here: at most one report per
// window, carrying the count it suppressed.
const SINK_REPORT_INTERVAL_MS = 5 * 60_000;
let lastSinkReport = 0;
let suppressedSinkFailures = 0;

/** Throttle decision, exported pure so the window is testable without a Sentry spy. */
export function shouldReportSinkFailure(now: number): boolean {
  if (now - lastSinkReport < SINK_REPORT_INTERVAL_MS) return false;
  lastSinkReport = now;
  return true;
}

/** Record one behavioral event. Best-effort, never throws. */
export async function recordEvent(e: EventInput): Promise<void> {
  try {
    // Discover search takes the AGGREGATE path: an atomic upsert into the
    // daily rollup (O(distinct terms/day) storage), never a raw event row —
    // the storage-design decision that lets search capture run unbounded.
    // PostHog still receives the raw event via the client's track().
    if (e.name === DISCOVER_SEARCH_EVENT) {
      const term = normalizeSearchTerm(e.props?.term);
      if (term) {
        await db.execute(
          sql`INSERT INTO search_term_daily (day, term, searches)
              VALUES (CURRENT_DATE, ${term}, 1)
              ON CONFLICT (day, term)
              DO UPDATE SET searches = search_term_daily.searches + 1`
        );
      }
      return;
    }
    // Validate props against the event's schema (lenient — log + store on miss).
    const schema = EVENT_PROPS[e.name];
    const props = e.props && schema ? parseLenient(schema, e.props, `event:${e.name}`) : e.props;
    // props bound as a (size-capped) JSON string, cast to jsonb by the column —
    // kept raw so the 4000-char guard is preserved (the query builder would
    // serialize the whole object). Routed through the Drizzle client.
    await db.execute(
      sql`INSERT INTO analytics_event (id, user_id, name, path, props)
          VALUES (${randomUUID()}, ${e.userId}, ${e.name.slice(0, 64)},
                  ${e.path ? e.path.slice(0, 256) : null},
                  ${props ? JSON.stringify(props).slice(0, 4000) : null})`
    );
  } catch (err) {
    console.warn("[analytics-event] recordEvent failed (swallowed):", err);
    // Best-effort semantics preserved: reportError itself never throws.
    if (shouldReportSinkFailure(Date.now())) {
      const suppressed = suppressedSinkFailures;
      suppressedSinkFailures = 0;
      reportError("analytics.recordEvent", err, { event: e.name, suppressedSinceLastReport: suppressed });
    } else {
      suppressedSinkFailures++;
    }
  }
}

const num = (v: unknown): number => Number(v ?? 0);

// ── Queries for the dashboard ────────────────────────────────────────────────

export interface BehavioralOverview {
  visitors: number; // distinct users with a page_view in range
  pageViews: number;
  events: number;
  hasData: boolean;
}

export async function behavioralOverview(r: Range): Promise<BehavioralOverview> {
  const where = rangeSql(r, sql`ts`);
  const { rows } = await db.execute<{
    visitors: string;
    pageviews: string;
    events: string;
  }>(
    sql`SELECT count(DISTINCT user_id) FILTER (WHERE name = 'page_view') AS visitors,
               count(*) FILTER (WHERE name = 'page_view') AS pageviews,
               count(*) AS events
          FROM analytics_event WHERE ${where}`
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
  const where = rangeSql(r, sql`ts`);
  const { rows } = await db.execute(
    sql`SELECT coalesce(path, '(unknown)') AS path,
               count(*) AS views,
               count(DISTINCT user_id) AS visitors
          FROM analytics_event
         WHERE ${where} AND name = 'page_view'
         GROUP BY 1 ORDER BY views DESC LIMIT ${limit}`
  );
  return rows.map((x) => ({ path: String(x.path), views: num(x.views), visitors: num(x.visitors) }));
}

export async function resumeVsNew(r: Range): Promise<{ mode: string; count: number }[]> {
  const where = rangeSql(r, sql`ts`);
  const { rows } = await db.execute(
    sql`SELECT coalesce(props->>'mode', 'unknown') AS mode, count(*) AS count
          FROM analytics_event
         WHERE ${where} AND name = 'chat_started'
         GROUP BY 1 ORDER BY count DESC`
  );
  return rows.map((x) => ({ mode: String(x.mode), count: num(x.count) }));
}

export interface OpenStats {
  characterOpens: number;
  distinctCharacters: number;
  chatsStarted: number;
}

export async function openStats(r: Range): Promise<OpenStats> {
  const where = rangeSql(r, sql`ts`);
  const { rows } = await db.execute<{
    opens: string;
    chars: string;
    starts: string;
  }>(
    sql`SELECT count(*) FILTER (WHERE name = 'character_opened') AS opens,
               count(DISTINCT props->>'character_id') FILTER (WHERE name = 'character_opened') AS chars,
               count(*) FILTER (WHERE name = 'chat_started') AS starts
          FROM analytics_event WHERE ${where}`
  );
  const x = rows[0];
  return {
    characterOpens: num(x?.opens),
    distinctCharacters: num(x?.chars),
    chatsStarted: num(x?.starts),
  };
}

// ── Memory extraction adoption + refusal rate (Concern 6 / gap-8) ─────────────
export interface MemoryExtractionStats {
  attempts: number;
  structured: number;
  freeText: number;
  extracted: number;
  empty: number;
  failed: number;
  refusals: number; // failed with reason='refusal' (content_filter) — the NSFW risk
  escalations: number;
  /** structured / attempts, 0..1 (0 when no attempts). */
  structuredAdoption: number;
  /** refusals / attempts, 0..1 — the "does JSON mode filter NSFW harder" signal. */
  refusalRate: number;
}

export async function memoryExtractionStats(r: Range): Promise<MemoryExtractionStats> {
  const where = rangeSql(r, sql`ts`);
  const { rows } = await db.execute<{
    attempts: string;
    structured: string;
    freetext: string;
    extracted: string;
    empty: string;
    failed: string;
    refusals: string;
    escalations: string;
  }>(
    sql`SELECT count(*) AS attempts,
               count(*) FILTER (WHERE props->>'path' = 'structured') AS structured,
               count(*) FILTER (WHERE props->>'path' = 'free_text') AS freetext,
               count(*) FILTER (WHERE props->>'outcome' = 'extracted') AS extracted,
               count(*) FILTER (WHERE props->>'outcome' = 'empty') AS empty,
               count(*) FILTER (WHERE props->>'outcome' = 'failed') AS failed,
               count(*) FILTER (WHERE props->>'reason' = 'refusal') AS refusals,
               count(*) FILTER (WHERE props->>'escalated' = 'true') AS escalations
          FROM analytics_event
         WHERE ${where} AND name = 'memory_extraction'`
  );
  const x = rows[0];
  const attempts = num(x?.attempts);
  return {
    attempts,
    structured: num(x?.structured),
    freeText: num(x?.freetext),
    extracted: num(x?.extracted),
    empty: num(x?.empty),
    failed: num(x?.failed),
    refusals: num(x?.refusals),
    escalations: num(x?.escalations),
    structuredAdoption: attempts ? num(x?.structured) / attempts : 0,
    refusalRate: attempts ? num(x?.refusals) / attempts : 0,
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
  const cw = sql`user_id = ${userId} AND ${rangeSql(r, sql`ts`)}`;
  const pvWhere = sql`user_id = ${userId} AND name='page_view' AND ${rangeSql(r, sql`ts`)}`;
  const [counts, pages, byDay] = await Promise.all([
    db.execute<{
      pv: string;
      co: string;
      dc: string;
      cs: string;
      rc: string;
      nc: string;
    }>(
      sql`SELECT count(*) FILTER (WHERE name='page_view') AS pv,
                 count(*) FILTER (WHERE name='character_opened') AS co,
                 count(DISTINCT props->>'character_id') FILTER (WHERE name='character_opened') AS dc,
                 count(*) FILTER (WHERE name='chat_started') AS cs,
                 count(*) FILTER (WHERE name='chat_started' AND props->>'mode'='resume') AS rc,
                 count(*) FILTER (WHERE name='chat_started' AND props->>'mode'='new') AS nc
            FROM analytics_event WHERE ${cw}`
    ),
    db.execute(
      sql`SELECT coalesce(path,'(unknown)') AS path, count(*) AS views
            FROM analytics_event WHERE ${pvWhere} GROUP BY 1 ORDER BY views DESC LIMIT 8`
    ),
    db.execute(
      sql`SELECT to_char(date_trunc('day', ts),'YYYY-MM-DD') AS day, count(*) AS visits
            FROM analytics_event WHERE ${pvWhere} GROUP BY 1 ORDER BY 1`
    ),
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
  const where = sql`user_id = ${userId} AND name IN ('page_view','app_heartbeat') AND ${rangeSql(r, sql`ts`)}`;
  const { rows } = await db.execute<{ ts: Date }>(
    sql`SELECT ts FROM analytics_event WHERE ${where} ORDER BY ts ASC`
  );
  if (rows.length === 0) return { sessions: 0, totalMs: 0, avgMs: 0, activeDays: 0, lastAt: null };
  const times = rows.map((x) => new Date(x.ts).getTime());
  // rows.length is non-zero (checked above), so times has at least one element.
  const first = times[0];
  if (first === undefined) return { sessions: 0, totalMs: 0, avgMs: 0, activeDays: 0, lastAt: null };
  const days = new Set<string>();
  let sessions = 1;
  let start = first;
  let prev = first;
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
    lastAt: new Date(times[times.length - 1] ?? prev).toISOString(),
  };
}

/**
 * Top normalized search terms over the last `days` (from the daily rollup —
 * exact counts, tiny scan). The admin-dashboard reader for "what are users
 * looking for"; per-user slicing is deliberately impossible here (no user_id).
 */
export async function topSearchTerms(
  days: number,
  limit = 20
): Promise<{ term: string; searches: number }[]> {
  const { rows } = await db.execute(
    sql`SELECT term, sum(searches) AS searches
          FROM search_term_daily
         WHERE day >= CURRENT_DATE - ${days}::int
         GROUP BY term ORDER BY searches DESC, term LIMIT ${limit}`
  );
  return rows.map((x) => ({ term: String(x.term), searches: num(x.searches) }));
}

export async function visitorsPerDay(r: Range): Promise<{ day: string; visitors: number }[]> {
  const where = rangeSql(r, sql`ts`);
  const { rows } = await db.execute(
    sql`SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD') AS day,
               count(DISTINCT user_id) AS visitors
          FROM analytics_event
         WHERE ${where} AND name = 'page_view'
         GROUP BY 1 ORDER BY 1`
  );
  return rows.map((x) => ({ day: String(x.day), visitors: num(x.visitors) }));
}
