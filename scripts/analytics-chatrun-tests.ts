// Numeric correctness test for the SQL-based chat-run duration stats
// (admin-analytics chatRunStats / userChatRuns, BE-7). The analytics smoke test
// only checks SHAPE; this seeds chats with KNOWN message timestamps and asserts
// the exact buckets/count/median/avg, so the SQL rewrite is proven equivalent to
// the old "load every chat tree, diff first/last message time" rule:
//   duration = (last message's `at`, by seq) − (first message's `at`, by seq),
//   for NON-deleted chats with ≥2 messages and a strictly-positive duration.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/analytics-chatrun-tests.ts

import { ensureDatabaseUrl } from "./test-support.ts";
import { seedLineage, shortIdSql } from "./lib/test-ids.mjs";

ensureDatabaseUrl();

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { wipeUsers } = await import("./test-support.ts");
  const A = await import("../src/lib/analytics/admin-analytics.ts");

  const userA = "chatrunUserA0";
  const userB = "chatrunUserB0";
  const charId = "char-cr";
  await wipeUsers(pgPool, [userA, userB]);
  // wipeUsers covers the per-user tables; clear the trash registry too in case a
  // prior run left a chat_deleted row for these ids.
  await pgPool.query(`DELETE FROM chat_deleted WHERE user_id = ANY($1)`, [[userA, userB]]);

  // chatRunStats() is PLATFORM-wide: it sees every qualifying chat in the database,
  // not just the ones seeded here. On a clean DB (CI) that is exactly our 4 chats; on
  // a dev DB — or simply after another suite in the same serial run left chats behind —
  // it is ours PLUS theirs. So measure a baseline first and assert the DELTA we caused.
  // Exact median/avg are a property of the whole population, which no delta can recover,
  // so those are asserted only when the platform starts empty (and SKIP loudly otherwise,
  // rather than fail on foreign data). The per-user assertions below stay exact and
  // hermetic — they are what actually pin the median/avg SQL.
  const baseline = await A.chatRunStats();
  const baseBucket = (label: string) => baseline.buckets.find((b) => b.label === label)?.count ?? 0;
  const cleanPlatform = baseline.count === 0;

  const insChat = async (uid: string, id: string) => {
    // `lineage_id` and `character_id` are FK-backed since 0065, so each user's
    // chats hang off a real (per-user) lineage and its card.
    const cardId = `${charId}-${uid}`;
    const lineageId = await seedLineage(pgPool, uid, `lin-${cardId}`, cardId);
    return pgPool.query(
      `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, summary, created_at, updated_at)
       VALUES ($1,${shortIdSql()},$2,$3,$4,'','',0,0)`,
      [id, uid, cardId, lineageId]
    );
  };
  let mid = 0;
  const insMsg = (chatId: string, seq: number, at: number, role = "user") =>
    pgPool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [`m-${chatId}-${mid++}`, chatId, seq, role, "x", at]
    );

  // userA fixtures (durations chosen to land in distinct buckets):
  await insChat(userA, "ca"); // 90s  → "1–5m"
  await insMsg("ca", 0, 1000); await insMsg("ca", 1, 31000); await insMsg("ca", 2, 91000);
  await insChat(userA, "cb"); // 2s   → "<1m"
  await insMsg("cb", 0, 0); await insMsg("cb", 1, 2000);
  await insChat(userA, "cc"); // 1 message → excluded (<2)
  await insMsg("cc", 0, 500);
  await insChat(userA, "cd"); // 3 messages but DELETED → excluded
  await insMsg("cd", 0, 0); await insMsg("cd", 1, 100); await insMsg("cd", 2, 500000);
  await pgPool.query(`INSERT INTO chat_deleted (user_id, item_id, added_at) VALUES ($1,$2,0)`, [userA, "cd"]);
  await insChat(userA, "ce"); // duration 0 → excluded (must be > 0)
  await insMsg("ce", 0, 5000); await insMsg("ce", 1, 5000);
  await insChat(userA, "cf"); // 7200001ms (>2h) → "2h+"
  await insMsg("cf", 0, 0); await insMsg("cf", 1, 7200001);

  // userB: one qualifying chat, 10s → "<1m" (proves per-user scoping).
  await insChat(userB, "cg");
  await insMsg("cg", 0, 0); await insMsg("cg", 1, 10000);

  console.log("\nChat-run duration stats (SQL, BE-7)");

  // ── userChatRuns(userA): qualifying = ca(90000), cb(2000), cf(7200001) ──
  const a = await A.userChatRuns(userA);
  const bucket = (s: typeof a, label: string) => s.buckets.find((b) => b.label === label)?.count ?? -1;
  check("userA count = 3 (excludes 1-msg, deleted, zero-duration)", a.count === 3, `got ${a.count}`);
  check("userA bucket <1m = 1 (cb)", bucket(a, "<1m") === 1);
  check("userA bucket 1–5m = 1 (ca)", bucket(a, "1–5m") === 1);
  check("userA bucket 5–30m = 0", bucket(a, "5–30m") === 0);
  check("userA bucket 30m–2h = 0", bucket(a, "30m–2h") === 0);
  check("userA bucket 2h+ = 1 (cf)", bucket(a, "2h+") === 1);
  check("userA median = 90000", a.medianMs === 90000, `got ${a.medianMs}`);
  check("userA avg = 2430667", a.avgMs === (2000 + 90000 + 7200001) / 3, `got ${a.avgMs}`);

  // ── userChatRuns(userB): only its own chat ──
  const b = await A.userChatRuns(userB);
  check("userB count = 1 (scoped — no userA chats)", b.count === 1, `got ${b.count}`);
  check("userB median = 10000", b.medianMs === 10000, `got ${b.medianMs}`);

  // ── chatRunStats(): platform-wide — asserted as a DELTA over the baseline, so
  //    foreign chats (dev data, or an earlier suite's leftovers) can't fail us ──
  const p = await A.chatRunStats();
  check("platform count += 4 (both users)", p.count === baseline.count + 4, `got ${p.count} (baseline ${baseline.count})`);
  check("platform <1m += 2 (cb, cg)", bucket(p, "<1m") === baseBucket("<1m") + 2);
  check("platform 1–5m += 1 (ca)", bucket(p, "1–5m") === baseBucket("1–5m") + 1);
  check("platform 2h+ += 1 (cf)", bucket(p, "2h+") === baseBucket("2h+") + 1);
  if (cleanPlatform) {
    check("platform median = 90000", p.medianMs === 90000, `got ${p.medianMs}`);
    check(
      "platform avg = 1825500.25",
      p.avgMs === (2000 + 10000 + 90000 + 7200001) / 4,
      `got ${p.avgMs}`
    );
  } else {
    console.log(
      `  \x1b[33m⊘ SKIP\x1b[0m platform median/avg — ${baseline.count} pre-existing qualifying chat(s) in this DB;` +
        " exact population stats need a clean DB (they run in CI). The per-user assertions above cover the same SQL."
    );
  }

  // ── maxChats cap bounds the qualifying chats ──
  const capped = await A.chatRunStats(1);
  check("maxChats=1 caps the sweep to a single chat", capped.count === 1, `got ${capped.count}`);

  await wipeUsers(pgPool, [userA, userB]);
  await pgPool.query(`DELETE FROM chat_deleted WHERE user_id = ANY($1)`, [[userA, userB]]);
  await pgPool.end().catch(() => {});

  console.log(
    fail === 0
      ? `\n\x1b[32m=== ${pass} passed, 0 failed ===\x1b[0m`
      : `\n\x1b[31m=== ${pass} passed, ${fail} failed ===\x1b[0m`
  );
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
