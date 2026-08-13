// Second "replica" for the cross-process chat-tree concurrency tests
// (concurrency-tests.ts Tests 4-6). A separate OS process has its OWN memory, so
// the old in-process mutex could NOT serialize it against the parent — only the
// Postgres advisory lock (item #15) can. This worker loads chats.ts, waits for a
// "go" handshake from the parent (so both are fully loaded and fire together for a
// tight race), performs one operation against the SHARED database, reports the
// outcome via IPC, and exits.
//
// Config arrives as JSON in argv[2]; the result goes back via process.send().

import { z } from "zod";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

// argv is an external boundary (CLAUDE.md rule 4): JSON.parse returns `any`, so
// annotating the const was a cast, not a check — a parent that sent the wrong
// shape produced `undefined` deep inside the race instead of failing here.
const WorkerCfgSchema = z.object({
  mode: z.enum(["append", "commitExtraction", "setAuthorsNote", "applyExtraction"]),
  userId: z.string(),
  chatId: z.string(),
  // append
  count: z.number().optional(),
  tag: z.string().optional(),
  // commitExtraction
  fromSeq: z.number().optional(),
  total: z.number().optional(),
  // setAuthorsNote
  note: z.string().optional(),
  // applyExtraction
  name: z.string().optional(),
});

async function main() {
  const cfg = WorkerCfgSchema.parse(JSON.parse(process.argv[2] ?? "{}"));
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const chats = await import("../src/lib/chat/chats.ts");
  const mem = await import("../src/lib/memory/chat-memory-entities.ts");
  const { withChatTx, lockKey } = await import("../src/lib/chat/chat-locks.ts");

  // Warm the pool connection BEFORE the handshake so this "replica" isn't paying
  // TCP/connection setup on its first real query — otherwise a single fast op
  // (commitExtraction / setSummary) lets the parent finish before this process's
  // cold first query even lands, and the race never happens.
  await chats.readChatById(cfg.userId, cfg.chatId).catch(() => null);

  // Handshake: signal loaded, then block until "go" arrives carrying a shared
  // wall-clock `startAt`. Both processes then spin-wait to that same instant and
  // fire together — a busy-spin (not setTimeout) aligns them to sub-ms, and it has
  // no IPC head-start, so even a single fast op (commitExtraction / setSummary)
  // genuinely races. Without this the parent finishes before "go" reaches the child.
  process.send?.({ ready: true });
  const startAt = await new Promise<number>((resolve) => {
    process.on("message", (m: unknown) => {
      const msg = m as { go?: boolean; startAt?: number };
      if (msg && msg.go) resolve(msg.startAt ?? Date.now());
    });
  });
  while (Date.now() < startAt) {
    /* spin to the shared start instant */
  }

  let result: Record<string, unknown> = {};
  try {
    if (cfg.mode === "append") {
      let ok = 0;
      let fail = 0;
      for (let i = 0; i < (cfg.count ?? 0); i++) {
        try {
          await chats.appendMessage(cfg.userId, cfg.chatId, {
            role: "user",
            content: `${cfg.tag}-${i}`,
          });
          ok++;
        } catch {
          fail++;
        }
      }
      result = { ok, fail };
    } else if (cfg.mode === "commitExtraction") {
      let committed = false;
      try {
        committed = await chats.commitExtraction(
          cfg.userId,
          cfg.chatId,
          cfg.fromSeq ?? 0,
          cfg.total ?? 0,
          async () => {}
        );
      } catch {
        committed = false;
      }
      result = { committed };
    } else if (cfg.mode === "setAuthorsNote") {
      try {
        await chats.setAuthorsNote(cfg.userId, cfg.chatId, cfg.note ?? "");
        result = { done: true };
      } catch (e) {
        result = { done: false, error: String(e) };
      }
    } else if (cfg.mode === "applyExtraction") {
      // The truncation-recovery write path post-fix (fragility sweep #9): the
      // entity upsert runs under the per-chat advisory lock, racing the parent's
      // commitExtraction (whose commit callback also writes entities under it).
      try {
        await withChatTx(lockKey(cfg.userId, cfg.chatId), () =>
          mem.applyExtraction(
            cfg.userId,
            cfg.chatId,
            [{ type: "character", name: cfg.name ?? "Racer", description: "from-replica" }],
            1
          )
        );
        result = { done: true };
      } catch (e) {
        result = { done: false, error: String(e) };
      }
    }
  } finally {
    process.send?.(result);
    await pgPool.end().catch(() => {});
  }
  process.exit(0);
}

void main();
