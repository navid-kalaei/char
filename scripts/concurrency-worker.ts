// Second "replica" for the cross-process chat-tree concurrency tests
// (concurrency-tests.ts Tests 4-6). A separate OS process has its OWN memory, so
// the old in-process mutex could NOT serialize it against the parent — only the
// Postgres advisory lock (item #15) can. This worker loads chats.ts, waits for a
// "go" handshake from the parent (so both are fully loaded and fire together for a
// tight race), performs one operation against the SHARED database, reports the
// outcome via IPC, and exits.
//
// Config arrives as JSON in argv[2]; the result goes back via process.send().

import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

interface WorkerCfg {
  mode: "append" | "commitExtraction" | "setAuthorsNote";
  userId: string;
  chatId: string;
  // append
  count?: number;
  tag?: string;
  // commitExtraction
  fromSeq?: number;
  total?: number;
  // setAuthorsNote
  note?: string;
}

async function main() {
  const cfg: WorkerCfg = JSON.parse(process.argv[2]);
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const chats = await import("../src/lib/chat/chats.ts");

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
    }
  } finally {
    process.send?.(result);
    await pgPool.end().catch(() => {});
  }
  process.exit(0);
}

void main();
