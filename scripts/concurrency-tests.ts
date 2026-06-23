// Proves the Phase-1 concurrency fix: every doc-store read-modify-write now goes
// through mutateDoc, whose transaction-scoped advisory lock serializes
// concurrent writers across all instances. The old in-process mutex (personas)
// and the bare read-then-write paths (lorebooks, settings, archive/trash/trust,
// publish-map) all dropped updates under true parallelism. These tests fire N
// genuinely-concurrent mutations and assert nothing is lost.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/concurrency-tests.ts
//
// Postgres-backed — loads DATABASE_URL from .env.local.

import { ensureDatabaseUrl } from "./test-support.ts";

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
  const personas = await import("../src/lib/personas.ts");
  const archive = await import("../src/lib/character-archive.ts");
  const settings = await import("../src/lib/settings.ts");

  const userId = "conctest0";
  await wipeUsers(pgPool, [userId]);

  const N = 25;

  // ── Test 1: N parallel createPersona — the case the in-process mutex covered.
  console.log("\nParallel createPersona (lost-update on the personas doc)");
  await Promise.all(
    Array.from({ length: N }, (_, i) => personas.createPersona(userId, { name: `P${i}` }))
  );
  const list = await personas.listPersonas(userId);
  check(`all ${N} personas survive concurrent creates`, list.personas.length === N, `got ${list.personas.length}`);
  check("no duplicate ids", new Set(list.personas.map((p) => p.id)).size === list.personas.length);

  // ── Test 2: N parallel archiveCharacter of distinct ids (id-set registry).
  console.log("\nParallel archiveCharacter (lost-update on the id-set registry)");
  await Promise.all(Array.from({ length: N }, (_, i) => archive.archiveCharacter(userId, `char-${i}`)));
  const archived = await archive.readArchivedIds(userId);
  check(`all ${N} archived ids survive`, archived.size === N, `got ${archived.size}`);

  // ── Test 3: concurrent writeSettings of DISJOINT fields all persist.
  // Old code: each call read the same snapshot and the last write clobbered the
  // others' fields. Serialized RMW keeps every field.
  console.log("\nParallel writeSettings (disjoint-field merge)");
  await Promise.all([
    settings.writeSettings(userId, { systemPrompt: "SYS" }),
    settings.writeSettings(userId, { jailbreakPrompt: "JB" }),
    settings.writeSettings(userId, { authorsNote: "AN" }),
    settings.writeSettings(userId, { summaryPrompt: "SUM" }),
  ]);
  const s = await settings.readSettings(userId);
  check(
    "all four independent fields persisted (no clobber)",
    s.systemPrompt === "SYS" && s.jailbreakPrompt === "JB" && s.authorsNote === "AN" && s.summaryPrompt === "SUM",
    JSON.stringify({ sys: s.systemPrompt, jb: s.jailbreakPrompt, an: s.authorsNote, sum: s.summaryPrompt })
  );

  await wipeUsers(pgPool, [userId]);
  await pgPool.end().catch(() => {});

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
