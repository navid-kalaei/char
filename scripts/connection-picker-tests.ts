// Pure-unit tests for the chat-header model picker's data layer:
//   - recents MRU / dedup / cap         (withRecentModel)
//   - favorites toggle + dedup          (toggleFavoriteModel)
//   - readSettings normalization        (drop junk, dedup, cap, sort newest-first)
//   - writeSettings round-trips both lists
//
// No network, no SillyTavern, no Postgres. Uses a throwaway user dir under
// data/users/ and removes it on the way out.
//
//   npm run test:connection-picker

import { mkdirSync, writeFileSync, rmSync } from "fs";
import * as settings from "../src/lib/settings.ts";
import { userDataDir, userDataPath } from "../src/lib/user-paths.ts";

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
  // --- withRecentModel: MRU, dedup, cap -----------------------------------
  const r1 = settings.withRecentModel([], { source: "loob", model: "a" }, 1);
  check("recent: first insert", r1.length === 1 && r1[0].model === "a");

  const r2 = settings.withRecentModel(r1, { source: "loob", model: "b" }, 2);
  check("recent: newest first", r2[0].model === "b" && r2[1].model === "a");

  const r3 = settings.withRecentModel(r2, { source: "loob", model: "a" }, 3);
  check("recent: re-use moves to front, no dupe", r3.length === 2 && r3[0].model === "a");

  const r4 = settings.withRecentModel(r3, { source: "openai", model: "a" }, 4);
  check("recent: same model id, different source is distinct", r4.length === 3 && r4[0].source === "openai");

  let rc: settings.RecentModel[] = [];
  for (let i = 0; i < 12; i++) rc = settings.withRecentModel(rc, { source: "s", model: `m${i}` }, i);
  check("recent: capped at 8", rc.length === 8);
  check("recent: cap keeps the newest", rc[0].model === "m11" && rc[7].model === "m4");

  // --- toggleFavoriteModel -------------------------------------------------
  let f = settings.toggleFavoriteModel([], { source: "openai", model: "gpt-4o" }, true);
  check("fav: pin adds", f.length === 1);
  f = settings.toggleFavoriteModel(f, { source: "openai", model: "gpt-4o" }, true);
  check("fav: pin again is idempotent", f.length === 1);
  f = settings.toggleFavoriteModel(f, { source: "loob", model: "gpt-4o" }, true);
  check("fav: same id, other source is a separate pin", f.length === 2 && f[0].source === "loob");
  f = settings.toggleFavoriteModel(f, { source: "openai", model: "gpt-4o" }, false);
  check("fav: unpin removes only the match", f.length === 1 && f[0].source === "loob");

  // --- readSettings normalization of malformed on-disk data ----------------
  mkdirSync(userDataDir(USER), { recursive: true });
  const dupes = Array.from({ length: 12 }, (_, i) => ({ source: "s", model: `m${i}`, usedAt: i }));
  const raw = {
    connection: { source: "loob", model: "loob-fast" },
    recentModels: [
      ...dupes,
      { source: "s", model: "m0", usedAt: 99 }, // duplicate of m0 — keep first seen
      { source: "", model: "x", usedAt: 1 }, // junk: no source
      { model: "y", usedAt: 1 }, // junk: missing source
      { source: "z" }, // junk: missing model
      "not-an-object",
    ],
    favoriteModels: [
      { source: "openai", model: "gpt-4o" },
      { source: "openai", model: "gpt-4o" }, // dupe
      { source: "loob", model: "" }, // junk
      42,
    ],
  };
  writeFileSync(userDataPath(USER, "settings.json"), JSON.stringify(raw), "utf-8");

  const read = await settings.readSettings(USER);
  check("read: recents drop junk + dedupe + cap to 8", read.recentModels.length === 8);
  check(
    "read: recents sorted newest-first by usedAt",
    read.recentModels[0].usedAt >= read.recentModels[1].usedAt
  );
  check(
    "read: recents every entry has source+model",
    read.recentModels.every((r) => r.source && r.model)
  );
  check("read: favorites drop junk + dedupe", read.favoriteModels.length === 1);
  check(
    "read: favorite kept intact",
    read.favoriteModels[0].source === "openai" && read.favoriteModels[0].model === "gpt-4o"
  );

  // --- writeSettings round-trips both lists --------------------------------
  const written = await settings.writeSettings(USER, {
    recentModels: [{ source: "claude", model: "claude-opus-4-6", usedAt: 5 }],
    favoriteModels: [{ source: "loob", model: "loob-smart" }],
  });
  check(
    "write: recents persisted",
    written.recentModels.length === 1 && written.recentModels[0].model === "claude-opus-4-6"
  );
  check(
    "write: favorites persisted",
    written.favoriteModels.length === 1 && written.favoriteModels[0].model === "loob-smart"
  );
  const reread = await settings.readSettings(USER);
  check("write: survives a re-read", reread.favoriteModels[0].model === "loob-smart");

  rmSync(userDataDir(USER), { recursive: true, force: true });
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  rmSync(userDataDir(USER), { recursive: true, force: true });
  console.error("harness error:", e);
  process.exit(2);
});
