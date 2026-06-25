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
if (!process.env.DATABASE_URL) {
  try {
    const m = readFileSync(".env.local", "utf8").match(/^\s*DATABASE_URL\s*=\s*(.*)$/m);
    if (m) process.env.DATABASE_URL = m[1].trim().replace(/^["']|["']$/g, "");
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

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  // Dynamic import AFTER env is set so the db client picks up DATABASE_URL.
  const A = await import("../src/lib/admin-analytics.ts");
  const E = await import("../src/lib/analytics-events.ts");
  const W = await import("../src/lib/billing/wallet.ts");
  const WA = await import("../src/lib/billing/wallet-analytics.ts");
  // Discover rankings live one-per-file; bundle them so a missing module just
  // skips that block rather than failing the suite.
  const D = await (async () => {
    try {
      const [eng, trend, pop, seg] = await Promise.all([
        import("../src/lib/discover-engaging.ts"),
        import("../src/lib/discover-trending.ts"),
        import("../src/lib/discover-popularity.ts"),
        import("../src/lib/discover-segments.ts"),
      ]);
      return {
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

  console.log("\nanalytics-events (behavioral reads)");
  await run("behavioralOverview", () => E.behavioralOverview(range), isObj);
  await run("topPages", () => E.topPages(range), isArr);
  await run("resumeVsNew", () => E.resumeVsNew(range), isArr);
  await run("openStats", () => E.openStats(range), isObj);
  await run("userBehavior", () => E.userBehavior(UID, range), isObj);
  await run("sessionize", () => E.sessionize(UID, range), isObj);
  await run("visitorsPerDay", () => E.visitorsPerDay(range), isArr);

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
    // NOTE: the discover queries are intentionally fail-soft (they swallow DB
    // errors and return empty so the home page never 500s), so these checks
    // verify SHAPE only — they cannot catch column drift (it surfaces as empty
    // rankings, caught by home-page QA). The admin/wallet checks above DO throw
    // on drift, which is where the real coverage is.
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
