// Proves the Phase-1 concurrency fix: every doc-store read-modify-write now goes
// through mutateDoc, whose transaction-scoped advisory lock serializes
// concurrent writers across all instances. The old in-process mutex (personas)
// and the bare read-then-write paths (lorebooks, settings, archive/trash/trust,
// publish-map) all dropped updates under true parallelism. These tests fire N
// genuinely-concurrent mutations and assert nothing is lost.
//
// Tests 4-6 additionally prove item #15 — the chat tree moved from an in-process
// mutex (chat-locks.ts) to a Postgres advisory lock (withChatTx). A single process
// CANNOT expose that bug: main's in-memory Map serializes same-process calls just
// as well as the advisory lock. So these fork a SECOND OS process
// (concurrency-worker.ts) sharing this Postgres — a genuine two-"replica" race
// (separate memory ⇒ separate Map ⇒ only the DB lock can serialize them). They
// PASS on this branch and FAIL on `main` (verified once by hand via git stash);
// they are NOT a CI-flakiness gate — a true two-replica test is simulated with two
// processes, not real replicas.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/concurrency-tests.ts
//
// Postgres-backed — loads DATABASE_URL from .env.local.

import { fork } from "node:child_process";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

/** Busy-spin to a shared wall-clock instant (sub-ms alignment, no IPC head-start). */
function spinUntil(ts: number): void {
  while (Date.now() < ts) {
    /* spin */
  }
}

/**
 * Fork the worker "replica". Returns a handle that resolves `ready` once the child
 * has loaded chats.ts, `go(startAt)` to release it at a shared instant, and `done`
 * for its reported result. Handshake + shared-startAt spin-wait = a tight,
 * deterministic race even for a single fast operation.
 */
function spawnReplica(cfg: Record<string, unknown>): {
  ready: Promise<void>;
  done: Promise<Record<string, unknown>>;
  go: (startAt: number) => void;
} {
  const child = fork("scripts/concurrency-worker.ts", [JSON.stringify(cfg)], {
    execArgv: process.execArgv, // inherit --import ./scripts/ts-register.mjs
  });
  let resolveReady!: () => void;
  let resolveDone!: (r: Record<string, unknown>) => void;
  const ready = new Promise<void>((r) => (resolveReady = r));
  const done = new Promise<Record<string, unknown>>((r) => (resolveDone = r));
  let result: Record<string, unknown> = {};
  child.on("message", (m: Record<string, unknown>) => {
    if (m?.ready) resolveReady();
    else result = m;
  });
  child.on("exit", () => resolveDone(result));
  return { ready, done, go: (startAt: number) => child.send({ go: true, startAt }) };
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

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { wipeUsers } = await import("./test-support.ts");
  const personas = await import("../src/lib/personas/personas.ts");
  const archive = await import("../src/lib/characters/character-archive.ts");
  const settings = await import("../src/lib/settings/settings.ts");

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

  // ── Cross-process chat-tree tests (item #15). Two processes, one Postgres. ──
  const chats = await import("../src/lib/chat/chats.ts");

  // `chat.lineage_id` is FK-backed since 0065, so these synthetic identities
  // have to be REAL lineage rows. They need no card: nothing below resolves a
  // character — the subject is the chat tree under concurrent writers.
  const cstore = await import("../src/lib/characters/character-store.ts");
  const lineages = new Map<string, string>();
  const cards = new Map<string, string>();
  for (const tag of ["4", "5b", "6b", "7"]) {
    // The card too, since 0066 FK'd `current_card_id`. `putCard` is
    // content-addressed, so it returns the id it derived rather than the one
    // we'd have guessed.
    const cardId = await cstore.putCard({ name: `conc-${tag}` }, null, 1000, null);
    const { id } = await cstore.createLineage(userId, cardId, "created", 1000);
    lineages.set(tag, id);
    cards.set(tag, cardId);
  }
  const card = (tag: string): string => {
    const id = cards.get(tag);
    if (!id) throw new Error(`fixture: no card seeded for ${tag}`);
    return id;
  };
  const lin = (tag: string): string => {
    const id = lineages.get(tag);
    if (!id) throw new Error(`fixture: no lineage seeded for ${tag}`);
    return id;
  };

  // ── Test 4: two replicas append to the SAME chat → distinct dense seqs, no loss.
  // On main both processes compute seq from an unlocked in-memory read and collide
  // on UNIQUE(chat_id, seq) (one insert throws / a write is lost).
  console.log("\nParallel appendMessage across two processes (seq collision / lost message)");
  {
    const chat = await chats.getOrCreateActiveChat(userId, lin("4"), card("4"));
    const chatId = chat.id;
    const K = 15;
    const replica = spawnReplica({ mode: "append", userId, chatId, count: K, tag: "replica" });
    await replica.ready;
    const startAt = Date.now() + 150;
    replica.go(startAt);
    spinUntil(startAt);
    let pOk = 0;
    let pFail = 0;
    for (let i = 0; i < K; i++) {
      try {
        await chats.appendMessage(userId, chatId, { role: "user", content: `parent-${i}` });
        pOk++;
      } catch {
        pFail++;
      }
    }
    const r = await replica.done;
    const expected = 2 * K;
    const { rows } = await pgPool.query<{ seq: number }>(
      "SELECT seq FROM chat_message WHERE chat_id = $1 ORDER BY seq",
      [chatId]
    );
    const seqs = rows.map((x) => x.seq);
    const distinct = new Set(seqs).size === seqs.length;
    const dense = seqs.every((s, i) => s === i);
    check(
      `all ${expected} appends persisted (no lost write)`,
      seqs.length === expected,
      `got ${seqs.length}; parentFail=${pFail}, replicaFail=${r.fail}`
    );
    check("seqs are distinct and dense 0..n-1 (no collision)", distinct && dense, JSON.stringify(seqs));
  }

  // ── Test 5: two replicas commitExtraction(fromSeq=0) → exactly ONE bills.
  // On main both pass the in-process CAS and both return true (double bill).
  console.log("\nConcurrent commitExtraction across two processes (double-bill)");
  {
    const chat = await chats.getOrCreateActiveChat(userId, lin("5b"), card("5b"));
    const chatId = chat.id;
    const total = 3;
    const replica = spawnReplica({ mode: "commitExtraction", userId, chatId, fromSeq: 0, total });
    await replica.ready;
    const startAt = Date.now() + 150;
    replica.go(startAt);
    spinUntil(startAt);
    let parentCommitted = false;
    try {
      parentCommitted = await chats.commitExtraction(userId, chatId, 0, total, async () => {});
    } catch {
      parentCommitted = false;
    }
    const r = await replica.done;
    const trues = (parentCommitted ? 1 : 0) + (r.committed ? 1 : 0);
    check(
      "commitExtraction commits exactly once (bills once)",
      trues === 1,
      `parent=${parentCommitted}, replica=${r.committed}`
    );
  }

  // ── Test 6: replica setAuthorsNote while parent setSummary → BOTH survive.
  // On main the later cross-process writer reads a stale row and blind-clobbers the
  // other column (whole-row upsert, no version guard).
  console.log("\nConcurrent setSummary + setAuthorsNote across two processes (blind clobber)");
  {
    const chat = await chats.getOrCreateActiveChat(userId, lin("6b"), card("6b"));
    const chatId = chat.id;
    const replica = spawnReplica({ mode: "setAuthorsNote", userId, chatId, note: "NOTE-A" });
    await replica.ready;
    const startAt = Date.now() + 150;
    replica.go(startAt);
    spinUntil(startAt);
    try {
      await chats.setSummary(userId, chatId, "SUM-S", 1);
    } catch {
      /* the loser of the CAS would throw; assertion below catches a lost write */
    }
    await replica.done;
    const final = await chats.readChatById(userId, chatId);
    check(
      "concurrent summary + authorsNote both persist (no blind clobber)",
      final?.summary === "SUM-S" && final?.authorsNote === "NOTE-A",
      JSON.stringify({ summary: final?.summary, note: final?.authorsNote })
    );
  }

  // ── Test 7: truncation recovery racing the locked commit path (fragility
  // sweep 2026-07-19 #9) → exactly ONE entity row. Pre-fix, the recovery
  // applyExtraction held no lock, so the two writers' SELECT→match→INSERT
  // interleaved and inserted duplicate entities (drawer dupes, double-counted
  // salience). Post-fix both writers hold the per-chat advisory lock (with the
  // (chat_id, name) unique index as backstop), so the loser MERGES.
  console.log("\nConcurrent entity applyExtraction across two processes (duplicate entity)");
  {
    const chat = await chats.getOrCreateActiveChat(userId, lin("7"), card("7"));
    const chatId = chat.id;
    const mem = await import("../src/lib/memory/chat-memory-entities.ts");
    const replica = spawnReplica({ mode: "applyExtraction", userId, chatId, name: "Racer" });
    await replica.ready;
    const startAt = Date.now() + 150;
    replica.go(startAt);
    spinUntil(startAt);
    // The commit path: entity write inside commitExtraction's advisory-locked tx.
    try {
      await chats.commitExtraction(userId, chatId, 0, 2, async () => {
        await mem.applyExtraction(
          userId,
          chatId,
          [{ type: "character", name: "Racer", description: "from-parent" }],
          1
        );
      });
    } catch {
      /* a thrown commit still must not leave a duplicate — asserted below */
    }
    const r = await replica.done;
    const { rows } = await pgPool.query<{ salience: number }>(
      "SELECT salience FROM chat_memory_entity WHERE chat_id = $1 AND name = 'Racer'",
      [chatId]
    );
    check(
      "exactly ONE entity row survives the race (no duplicate)",
      rows.length === 1,
      `got ${rows.length}; replica=${JSON.stringify(r)}`
    );
    check(
      "the loser MERGED into the winner (salience seed 100 + one re-mention +5)",
      rows[0]?.salience === 105,
      `salience=${rows[0]?.salience}`
    );
  }

  await wipeUsers(pgPool, [userId]);
  await pgPool.end().catch(() => {});

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
