// Drift smoke-test for the raw-SQL read surfaces. The analytics / discover /
// wallet-stats queries execute through db.execute(sql`…`) with ASSERTED row
// types (the generic is a cast, not a compiler-checked shape). So a renamed or
// dropped column wouldn't fail `tsc` — it would surface only at runtime as a
// Postgres error or a NaN. This suite executes every one of those queries
// against the dev DB and asserts it runs + returns the right SHAPE, turning that
// silent drift into a failing test. It does NOT assert specific numbers (the DB
// may be empty); it proves the SQL is still valid against the live schema.
//
//   npm run test:analytics
//
// Needs DATABASE_URL (loaded from .env.local below, mirroring the other suites).

import { readFileSync } from "fs";
// Pure + framework-free (no DB) so it's imported statically and always tested,
// even on the DATABASE_URL-less SKIP path below.
import { sendFailureReason } from "../src/lib/chat/chat-message.ts";
if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1]?.trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}

let pass = 0;
let fail = 0;

/** Run `fn` and assert it neither throws nor returns undefined; `shape` is an
 * optional extra predicate on the result. A thrown Postgres/column error or a
 * reqNum() drift-guard failure fails the check. */
async function run(name: string, fn: () => Promise<unknown>, shape?: (r: unknown) => boolean): Promise<void> {
  try {
    const r = await fn();
    const ok = r !== undefined && (!shape || shape(r));
    if (ok) {
      pass++;
      console.log(`  \x1b[32m✓\x1b[0m ${name}`);
    } else {
      fail++;
      console.log(`  \x1b[31m✗ ${name}\x1b[0m — unexpected shape: ${JSON.stringify(r)?.slice(0, 120)}`);
    }
  } catch (err) {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m — threw: ${(err as Error)?.message ?? String(err)}`);
  }
}

const isArr = (r: unknown) => Array.isArray(r);
const isObj = (r: unknown) => typeof r === "object" && r !== null;
const isNum = (r: unknown) => typeof r === "number" && Number.isFinite(r);

/** Synchronous boolean assertion (for pure functions / membership checks). */
function assert(name: string, cond: boolean): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m`);
  }
}

/**
 * Pure checks that don't need the DB — the send-failure reason mapping (the
 * server code → analytics `reason` derivation), so a regression there fails
 * even without a database. Mirrors the streaming hook's call sites:
 *   - a server-classified code passes straight through (incl. the BYOK "no_key")
 *   - no response at all (httpStatus === null) → "network"
 *   - a response with no code (empty body / empty stream) → "unknown"
 */
function pureChecks(): void {
  console.log("\nsendFailureReason (server code → analytics reason)");
  // BYOK "no API key" (ST credential guard → classifyUpstreamError) must stay
  // distinguishable — it's a code, so it passes through verbatim.
  assert('no_key code passes through', sendFailureReason("no_key", 400) === "no_key");
  assert('insufficient_credit passes through', sendFailureReason("insufficient_credit", 402) === "insufficient_credit");
  assert('auth passes through', sendFailureReason("auth", 401) === "auth");
  // Mid-stream error carrying a code but no HTTP status → still the code.
  assert('code wins over null status', sendFailureReason("provider_down", null) === "provider_down");
  // Transport/network failure: no response at all.
  assert('undefined + null status → network', sendFailureReason(undefined, null) === "network");
  assert('null code + null status → network', sendFailureReason(null, null) === "network");
  // A response arrived (has a status) but carried no code → unknown, not network.
  assert('undefined code + 200 → unknown', sendFailureReason(undefined, 200) === "unknown");
  assert('empty code is falsy → unknown', sendFailureReason("", 500) === "unknown");
}

async function main() {
  // DB-free checks run regardless (the reason-mapping regression guard).
  pureChecks();

  if (!process.env.DATABASE_URL) {
    console.log("\n  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found (DB checks)");
    console.log(`\n${pass} passed, ${fail} failed\n`);
    if (fail > 0) process.exit(1);
    return;
  }
  // Dynamic import AFTER env is set so the db client picks up DATABASE_URL.
  const A = await import("../src/lib/analytics/admin-analytics.ts");
  const E = await import("../src/lib/analytics/analytics-events.ts");
  const W = await import("../src/lib/billing/wallet.ts");
  const WA = await import("../src/lib/billing/wallet-analytics.ts");
  // Discover rankings live one-per-file; bundle them so a missing module just
  // skips that block rather than failing the suite.
  const D = await (async () => {
    try {
      const [eng, trend, pop, seg, react, story] = await Promise.all([
        import("../src/lib/discover/discover-engaging.ts"),
        import("../src/lib/discover/discover-trending.ts"),
        import("../src/lib/discover/discover-popularity.ts"),
        import("../src/lib/discover/discover-segments.ts"),
        import("../src/lib/discover/discover-reactions.ts"),
        import("../src/lib/discover/discover-stories.ts"),
      ]);
      return {
        queryEngaging: eng.queryEngaging,
        queryTrending: trend.queryTrending,
        queryPopularity: pop.queryPopularity,
        querySegment: seg.querySegment,
        queryCharacterReactions: react.queryCharacterReactions,
        queryCharacterStoryCounts: story.queryCharacterStoryCounts,
        getEngagingRanking: eng.getEngagingRanking,
        getTrendingRanking: trend.getTrendingRanking,
        getCharacterPopularityMap: pop.getCharacterPopularityMap,
        getAllSegmentRankings: seg.getAllSegmentRankings,
      };
    } catch {
      return null;
    }
  })();

  const range: { from: Date | null; to: Date | null } = { from: null, to: null };
  const listOpts = { q: "", sort: "requests", dir: "desc" as const, limit: 5, offset: 0 };
  // Non-existent ids — the SQL still executes (returns empty), which is all we
  // need to validate the query against the schema.
  const UID = "__smoke_user__";
  const KEY = "__smoke_char__";
  const MODEL = "__smoke_model__";

  console.log("\nadmin-analytics (raw aggregate queries)");
  await run("getOverview", () => A.getOverview(range), isObj);
  await run("topCharacters", () => A.topCharacters(range), isArr);
  await run("modelUsage", () => A.modelUsage(range), isArr);
  await run("modelPerCharacter", () => A.modelPerCharacter(range), isArr);
  await run("initialModel", () => A.initialModel(), isArr);
  await run("midChatSwitches", () => A.midChatSwitches(range), isObj);
  await run("demographicsPerCharacter", () => A.demographicsPerCharacter(range), isArr);
  await run("dailySeries", () => A.dailySeries(range), isArr);
  await run("userModels", () => A.userModels(UID), isObj);
  await run("userMidChatSwitches", () => A.userMidChatSwitches(UID, range), isObj);
  await run("userChatModels", () => A.userChatModels(UID), isArr);
  await run("characterList", () => A.characterList(range, listOpts), isObj);
  await run("modelList", () => A.modelList(range, listOpts), isObj);
  await run("characterDetail (unknown → null)", () => A.characterDetail(range, KEY), (r) => r === null || isObj(r));
  await run("modelDetail (unknown → null)", () => A.modelDetail(range, MODEL), (r) => r === null || isObj(r));
  await run("chatModelTimelines", () => A.chatModelTimelines(UID), isObj);
  await run("userTopCharacters", () => A.userTopCharacters(UID, range), isArr);
  // Images tab — the three-table read (generated_image / wallet_ledger /
  // wallet_reserve). The ROLLUP totals and the lineage→card name join are exactly
  // the kind of raw SQL `tsc` cannot check (rule 15), and imageSpend runs money
  // through reqNum, so a renamed column throws here rather than reading as $0.
  await run("imageGenerationStats", () => A.imageGenerationStats(range), isObj);
  await run("imageDailySeries", () => A.imageDailySeries(range), isArr);
  await run("imageModelCounts", () => A.imageModelCounts(range), isArr);
  await run("topImageCharacters", () => A.topImageCharacters(range), isArr);
  await run("imageSpend", () => A.imageSpend(range), (r) => isObj(r) && isNum((r as { totalMicro: number }).totalMicro));
  await run("imageReserveOutcomes", () => A.imageReserveOutcomes(range), isArr);
  // A bounded range exercises the epoch-ms → timestamptz conversion in the
  // predicate (generated_image.created_at is a bigint, not a timestamp).
  await run(
    "imageGenerationStats (bounded range)",
    () => A.imageGenerationStats({ from: new Date(Date.now() - 7 * 86_400_000), to: new Date() }),
    isObj,
  );

  console.log("\nanalytics-events (behavioral reads)");
  await run("behavioralOverview", () => E.behavioralOverview(range), isObj);
  await run("topPages", () => E.topPages(range), isArr);
  await run("resumeVsNew", () => E.resumeVsNew(range), isArr);
  await run("openStats", () => E.openStats(range), isObj);
  await run("userBehavior", () => E.userBehavior(UID, range), isObj);
  await run("sessionize", () => E.sessionize(UID, range), isObj);
  await run("visitorsPerDay", () => E.visitorsPerDay(range), isArr);

  // ── Activation-funnel events: allowlist + write→read round-trip ─────────────
  // These are the three names the chat composer now emits. The route silently
  // drops any name not in CLIENT_EVENTS, so first assert membership; then prove
  // recordEvent persists each one's metadata props (lenient, never throws) so
  // the admin funnel can read them back out of analytics_event.
  console.log("\nactivation funnel (allowlist + recordEvent round-trip)");
  assert('CLIENT_EVENTS has message_sent', E.CLIENT_EVENTS.has("message_sent"));
  assert('CLIENT_EVENTS has message_send_failed', E.CLIENT_EVENTS.has("message_send_failed"));
  assert('CLIENT_EVENTS has composer_focused', E.CLIENT_EVENTS.has("composer_focused"));

  const { pgPool } = await import("../src/lib/auth/db.ts");
  const EVT_UID = "__smoke_funnel_user__";
  await pgPool.query(`DELETE FROM analytics_event WHERE user_id=$1`, [EVT_UID]).catch(() => {});
  // Read back the most-recent props blob for (user, name).
  async function readBack(name: string): Promise<Record<string, unknown> | null> {
    const { rows } = await pgPool.query(
      `SELECT props FROM analytics_event WHERE user_id=$1 AND name=$2 ORDER BY ts DESC LIMIT 1`,
      [EVT_UID, name]
    );
    return (rows[0]?.props as Record<string, unknown> | undefined) ?? null;
  }

  await run(
    "message_sent round-trips is_first_user_message",
    async () => {
      await E.recordEvent({
        userId: EVT_UID,
        name: "message_sent",
        props: { character_id: "lin_1", card_id: "card_1", chat_id: "c1", is_first_user_message: true, message_count: 1 },
      });
      return readBack("message_sent");
    },
    (r) => isObj(r) && (r as { is_first_user_message?: unknown }).is_first_user_message === true
  );

  await run(
    "message_send_failed round-trips reason=no_key + http_status",
    async () => {
      await E.recordEvent({
        userId: EVT_UID,
        name: "message_send_failed",
        props: { character_id: "lin_1", chat_id: "c1", reason: sendFailureReason("no_key", 400), http_status: 400 },
      });
      return readBack("message_send_failed");
    },
    (r) => {
      const p = r as { reason?: unknown; http_status?: unknown };
      return isObj(r) && p.reason === "no_key" && p.http_status === 400;
    }
  );

  await run(
    "message_send_failed round-trips network fallback",
    async () => {
      // Clear the prior no_key row so readBack (ORDER BY ts) is unambiguous even
      // if the two inserts land in the same timestamp tick.
      await pgPool.query(`DELETE FROM analytics_event WHERE user_id=$1 AND name=$2`, [
        EVT_UID,
        "message_send_failed",
      ]);
      await E.recordEvent({
        userId: EVT_UID,
        name: "message_send_failed",
        // No response → null status → "network"; null http_status is dropped by
        // JSON.stringify, so it reads back absent (not a string "null").
        props: { character_id: "lin_1", chat_id: "c1", reason: sendFailureReason(undefined, null), http_status: null },
      });
      return readBack("message_send_failed");
    },
    (r) => isObj(r) && (r as { reason?: unknown }).reason === "network"
  );

  await run(
    "composer_focused round-trips character_id",
    async () => {
      await E.recordEvent({
        userId: EVT_UID,
        name: "composer_focused",
        props: { character_id: "lin_1", chat_id: "c1" },
      });
      return readBack("composer_focused");
    },
    (r) => isObj(r) && (r as { character_id?: unknown }).character_id === "lin_1"
  );

  // Job lifecycle (Layer 3): only job_canceled is client-forgeable; the store
  // must round-trip the shared props shape (kind/reason enums from job-events).
  console.log("\njob lifecycle (allowlist + recordEvent round-trip)");
  assert('CLIENT_EVENTS has job_canceled', E.CLIENT_EVENTS.has("job_canceled"));
  assert('CLIENT_EVENTS lacks job_started (server-only)', !E.CLIENT_EVENTS.has("job_started"));
  await run(
    "job_started round-trips kind + reason + ids",
    async () => {
      await E.recordEvent({
        userId: EVT_UID,
        name: "job_started",
        props: { kind: "studio_turn", job_id: "t1", session_id: "s1", character_id: "lin_1" },
      });
      return readBack("job_started");
    },
    (r) => {
      const p = r as { kind?: unknown; job_id?: unknown };
      return isObj(r) && p.kind === "studio_turn" && p.job_id === "t1";
    }
  );
  await run(
    "job_canceled round-trips a closed reason",
    async () => {
      await E.recordEvent({
        userId: EVT_UID,
        name: "job_canceled",
        props: { kind: "chat_import", reason: "user_canceled" },
      });
      return readBack("job_canceled");
    },
    (r) => isObj(r) && (r as { reason?: unknown }).reason === "user_canceled"
  );
  // Latency: creator_build now carries the build's wall clock (the number the
  // admin Builds tab cross-checks against creator_cast_member.ready_at).
  await run(
    "job_succeeded round-trips duration_ms",
    async () => {
      await E.recordEvent({
        userId: EVT_UID,
        name: "job_succeeded",
        props: { kind: "creator_build", job_id: "m1", character_id: "lin_1", duration_ms: 91_234 },
      });
      return readBack("job_succeeded");
    },
    (r) => isObj(r) && (r as { duration_ms?: unknown }).duration_ms === 91_234
  );

  // Discover search: the storage-design contract — recordEvent must land in the
  // DAILY ROLLUP (atomic upsert), never as a raw analytics_event row.
  console.log("\ndiscover search (rollup upsert, no raw rows)");
  const TERM = "__smoke search term";
  await pgPool.query(`DELETE FROM search_term_daily WHERE term LIKE '__smoke%'`).catch(() => {});
  await run(
    "two searches upsert ONE rollup row with searches=2 (normalized)",
    async () => {
      await E.recordEvent({ userId: EVT_UID, name: "discover_searched", props: { term: "  __SMOKE  Search   TERM " } });
      await E.recordEvent({ userId: EVT_UID, name: "discover_searched", props: { term: TERM } });
      const { rows } = await pgPool.query(
        `SELECT searches FROM search_term_daily WHERE day = CURRENT_DATE AND term = $1`,
        [TERM]
      );
      return rows;
    },
    (r) => Array.isArray(r) && r.length === 1 && Number((r[0] as { searches: unknown }).searches) === 2
  );
  await run(
    "no raw analytics_event row is written for discover_searched",
    async () => {
      const { rows } = await pgPool.query(
        `SELECT count(*)::int AS n FROM analytics_event WHERE user_id=$1 AND name='discover_searched'`,
        [EVT_UID]
      );
      return Number((rows[0] as { n: unknown }).n);
    },
    (r) => r === 0
  );
  await run(
    "a noise term (1 char) writes nothing",
    async () => {
      await E.recordEvent({ userId: EVT_UID, name: "discover_searched", props: { term: "x" } });
      const { rows } = await pgPool.query(
        `SELECT count(*)::int AS n FROM search_term_daily WHERE term = 'x'`
      );
      return Number((rows[0] as { n: unknown }).n);
    },
    (r) => r === 0
  );
  await pgPool.query(`DELETE FROM search_term_daily WHERE term LIKE '__smoke%'`).catch(() => {});
  await run("topSearchTerms reads the rollup", () => E.topSearchTerms(30), isArr);

  // Clean up the throwaway rows.
  await pgPool.query(`DELETE FROM analytics_event WHERE user_id=$1`, [EVT_UID]).catch(() => {});

  console.log("\nwallet stats (raw aggregate reads + reqNum drift guards)");
  await run("getBalance", () => W.getBalance(UID), isObj);
  await run("getLedger", () => W.getLedger(UID), isArr);
  await run("getLedgerStats", () => W.getLedgerStats(UID), isObj);
  await run("getNegativeWallets", () => WA.getNegativeWallets(), isArr);
  await run("getClawbackEvents", () => WA.getClawbackEvents(), isArr);
  await run("getRiskCounts", () => WA.getRiskCounts(), isObj);
  await run("getUserBreakdown", () => WA.getUserBreakdown(), isArr);
  await run("getPlatformStats", () => WA.getPlatformStats(), isObj);
  await run("verifyBalanceInvariant", () => W.verifyBalanceInvariant(UID), isObj);

  if (D) {
    // The cached getters are fail-soft (shelfFallback: an empty shelf, never a
    // 500), so they can only prove SHAPE. The raw query functions THROW, so these
    // execute the SQL for real (fragility rule 15) — Trending's `unknown +
    // unknown` hid behind the fail-soft for three months (VT-119).
    console.log("\ndiscover (raw queries — executed, throw on SQL errors)");
    await run("queryEngaging", () => D.queryEngaging(), isArr);
    await run("queryTrending", () => D.queryTrending(), isArr);
    await run("queryPopularity", () => D.queryPopularity(), isObj);
    await run("querySegment", () => D.querySegment("female"), isArr);
    await run("queryCharacterReactions", () => D.queryCharacterReactions(), isObj);
    await run("queryCharacterStoryCounts", () => D.queryCharacterStoryCounts(), isObj);
    console.log("\ndiscover (cached rankings — shape only, fail-soft)");
    await run("getEngagingRanking", () => D.getEngagingRanking(), isArr);
    await run("getTrendingRanking", () => D.getTrendingRanking(), isArr);
    await run("getCharacterPopularityMap", () => D.getCharacterPopularityMap(), isObj);
    await run("getAllSegmentRankings", () => D.getAllSegmentRankings(), isObj);
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  if (fail > 0) process.exit(1);
}

main().then(() => process.exit(0));
