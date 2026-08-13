// Tests for the chat-header model picker's data layer:
//   - recents MRU / dedup / cap         (withRecentModel — pure)
//   - favorites toggle + dedup          (toggleFavoriteModel — pure)
//   - readSettings normalization        (drop junk, dedup, cap, sort newest-first)
//   - writeSettings round-trips both lists
//
// Settings live in Postgres (user_settings), so this needs DATABASE_URL; the
// pure list helpers don't touch the DB. Seeds a raw doc + cleans up by user id.
//
//   npm run test:connection-picker

import { readFileSync } from "fs";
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
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const USER = "connection-picker-test-user";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const settings = await import("../src/lib/settings/settings.ts");
  const { writeDoc } = await import("../src/lib/db/doc-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const cleanup = () =>
    pgPool.query(`DELETE FROM user_settings WHERE id = $1`, [USER]).catch(() => {});
  await cleanup();

  // --- withRecentModel: MRU, dedup, cap (pure) -----------------------------
  const r1 = settings.withRecentModel([], { source: "char", model: "a" }, 1);
  check("recent: first insert", r1.length === 1 && r1[0]?.model === "a");
  const r2 = settings.withRecentModel(r1, { source: "char", model: "b" }, 2);
  check("recent: newest first", r2[0]?.model === "b" && r2[1]?.model === "a");
  const r3 = settings.withRecentModel(r2, { source: "char", model: "a" }, 3);
  check("recent: re-use moves to front, no dupe", r3.length === 2 && r3[0]?.model === "a");
  const r4 = settings.withRecentModel(r3, { source: "openai", model: "a" }, 4);
  check("recent: same model id, different source is distinct", r4.length === 3 && r4[0]?.source === "openai");
  let rc: import("../src/lib/settings/settings.ts").RecentModel[] = [];
  for (let i = 0; i < 12; i++) rc = settings.withRecentModel(rc, { source: "s", model: `m${i}` }, i);
  check("recent: capped to 8", rc.length === 8);

  // --- toggleFavoriteModel (pure) ------------------------------------------
  let f = settings.toggleFavoriteModel([], { source: "openai", model: "gpt-4o" }, true);
  check("fav: pin adds", f.length === 1);
  f = settings.toggleFavoriteModel(f, { source: "openai", model: "gpt-4o" }, true);
  check("fav: re-pin no dupe", f.length === 1);
  f = settings.toggleFavoriteModel(f, { source: "char", model: "gpt-4o" }, true);
  check("fav: same id, other source is a separate pin", f.length === 2);
  f = settings.toggleFavoriteModel(f, { source: "openai", model: "gpt-4o" }, false);
  check("fav: unpin removes only the match", f.length === 1 && f[0]?.source === "char");

  // --- readSettings normalization of a malformed stored doc ----------------
  await writeDoc("user_settings", USER, {
    connection: { source: "char", model: "char-fast" },
    recentModels: [
      ...Array.from({ length: 12 }, (_, i) => ({ source: "s", model: `m${i}`, usedAt: i })),
      { source: "s", model: "m0", usedAt: 99 }, // duplicate of m0 — keep first seen
      { source: "", model: "x", usedAt: 1 }, // junk: no source
      { model: "y", usedAt: 1 }, // junk: missing source
      { source: "z" }, // junk: missing model
      "not-an-object",
    ],
    favoriteModels: [
      { source: "openai", model: "gpt-4o" },
      { source: "openai", model: "gpt-4o" }, // dupe
      { source: "char", model: "" }, // junk
      42,
    ],
  });

  const read = await settings.readSettings(USER);
  check("read: recents drop junk + dedupe + cap to 8", read.recentModels.length === 8);
  check(
    "read: recents sorted newest-first by usedAt",
    (read.recentModels[0]?.usedAt ?? -Infinity) >= (read.recentModels[1]?.usedAt ?? Infinity)
  );
  check("read: recents every entry has source+model", read.recentModels.every((r) => r.source && r.model));
  check("read: favorites drop junk + dedupe", read.favoriteModels.length === 1);
  check(
    "read: favorite kept intact",
    read.favoriteModels[0]?.source === "openai" && read.favoriteModels[0].model === "gpt-4o"
  );

  // --- writeSettings round-trips both lists --------------------------------
  const written = await settings.writeSettings(USER, {
    recentModels: [{ source: "claude", model: "claude-opus-4-6", usedAt: 5 }],
    favoriteModels: [{ source: "char", model: "char-smart" }],
  });
  check("write: recents persisted", written.recentModels.length === 1 && written.recentModels[0]?.model === "claude-opus-4-6");
  check("write: favorites persisted", written.favoriteModels.length === 1 && written.favoriteModels[0]?.model === "char-smart");
  const reread = await settings.readSettings(USER);
  check("write: survives a re-read", reread.favoriteModels[0]?.model === "char-smart");

  // --- memoryModel override: per-user, round-trips, defaults blank ----------
  // The BYOK extraction-model lever (Concern 3). Unlike summaryModel it is a
  // PER-USER setting — so it must persist for a normal user and must NOT be
  // blanked by redactAdminFieldsForUser (which strips the admin-only overrides).
  const memWritten = await settings.writeSettings(USER, { memoryModel: "cheap/byok-extractor" });
  check("memoryModel: persisted through writeSettings", memWritten.memoryModel === "cheap/byok-extractor");
  const memReread = await settings.readSettings(USER);
  check("memoryModel: survives a re-read", memReread.memoryModel === "cheap/byok-extractor");
  check(
    "memoryModel: NOT redacted for a non-admin user (it's per-user, not admin-only)",
    settings.redactAdminFieldsForUser(memReread).memoryModel === "cheap/byok-extractor"
  );
  check(
    "memoryModel: summaryModel IS still redacted for a non-admin (guards the contrast)",
    settings.redactAdminFieldsForUser({ ...memReread, summaryModel: "admin-only" }).summaryModel === ""
  );
  const memCleared = await settings.writeSettings(USER, { memoryModel: "" });
  check("memoryModel: clearing to blank round-trips (default = use chat model)", memCleared.memoryModel === "");

  await cleanup();
  await pgPool.end().catch(() => {});
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
