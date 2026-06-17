#!/usr/bin/env node
// Thread-shape baseline: reads every persisted chat file and reports the
// distribution of messages-per-thread, thread age, and estimated history-token
// size. This is the prior that informs the context/summary/vector-memory
// architecture decision — the same shape the `message_sent` PostHog event
// surfaces for the live post-launch cohort, but computable from disk today.
//
//   node scripts/thread-stats.mjs            # all users
//   node scripts/thread-stats.mjs --user <id>
//
// Read-only: opens chat JSON under data/users/<id>/chats/*.json, writes nothing.

import { promises as fs } from "fs";
import path from "path";

const USERS_DIR = path.join(process.cwd(), "data", "users");

// Window math: a 130k-token model, minus a realistic fixed overhead for the
// character card + persona + lorebook + author's note + system prompt, leaves
// roughly this many tokens for raw chat history. Tune to taste.
const WINDOW_TOKENS = 130_000;
const FIXED_OVERHEAD_TOKENS = 12_000;
const USABLE_HISTORY_TOKENS = WINDOW_TOKENS - FIXED_OVERHEAD_TOKENS;
// Cheap char→token estimate (~4 chars/token for English prose). Good enough for
// a distribution; not a substitute for a real tokenizer on any single thread.
const CHARS_PER_TOKEN = 4;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function pct(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function summarize(label, values, fmt = (v) => String(v)) {
  const s = [...values].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const mean = s.length ? sum / s.length : 0;
  console.log(`\n${label}  (n=${s.length})`);
  console.log(`  min   ${fmt(s[0] ?? 0)}`);
  console.log(`  p50   ${fmt(pct(s, 50))}`);
  console.log(`  p90   ${fmt(pct(s, 90))}`);
  console.log(`  p99   ${fmt(pct(s, 99))}`);
  console.log(`  max   ${fmt(s[s.length - 1] ?? 0)}`);
  console.log(`  mean  ${fmt(Math.round(mean))}`);
}

function fmtDuration(ms) {
  if (ms <= 0) return "0";
  if (ms < HOUR_MS) return `${(ms / 60000).toFixed(0)}m`;
  if (ms < DAY_MS) return `${(ms / HOUR_MS).toFixed(1)}h`;
  return `${(ms / DAY_MS).toFixed(1)}d`;
}

async function listUserIds() {
  const only = arg("--user");
  if (only) return [only];
  try {
    const entries = await fs.readdir(USERS_DIR, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function readChatsForUser(userId) {
  const dir = path.join(USERS_DIR, userId, "chats");
  let files = [];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const chats = [];
  for (const f of files) {
    try {
      chats.push(JSON.parse(await fs.readFile(path.join(dir, f), "utf8")));
    } catch {
      // skip unreadable/partial files
    }
  }
  return chats;
}

async function main() {
  const userIds = await listUserIds();
  const threads = [];

  for (const userId of userIds) {
    for (const chat of await readChatsForUser(userId)) {
      const messages = Array.isArray(chat.messages) ? chat.messages : [];
      if (messages.length === 0) continue;
      const first = messages[0];
      const last = messages[messages.length - 1];
      const userMsgs = messages.filter((m) => m.role === "user").length;
      const chars = messages.reduce(
        (a, m) => a + (typeof m.content === "string" ? m.content.length : 0),
        0
      );
      threads.push({
        messageCount: messages.length,
        userMsgs,
        ageMs: (last?.at ?? chat.updatedAt ?? 0) - (first?.at ?? chat.createdAt ?? 0),
        estTokens: Math.round(chars / CHARS_PER_TOKEN),
      });
    }
  }

  console.log("=".repeat(56));
  console.log(`THREAD-SHAPE BASELINE  —  ${threads.length} threads, ${userIds.length} users`);
  console.log("=".repeat(56));

  if (threads.length === 0) {
    console.log("\nNo chat threads found under data/users/*/chats/.");
    return;
  }

  summarize("messages per thread", threads.map((t) => t.messageCount));
  summarize("user turns per thread", threads.map((t) => t.userMsgs));
  summarize("thread age (first → last message)", threads.map((t) => t.ageMs), fmtDuration);
  summarize("estimated history tokens", threads.map((t) => t.estTokens), (v) => v.toLocaleString());

  const overflow = threads.filter((t) => t.estTokens > USABLE_HISTORY_TOKENS).length;
  const resumedOverDay = threads.filter((t) => t.ageMs > DAY_MS).length;
  console.log("\n" + "-".repeat(56));
  console.log("ARCHITECTURE SIGNAL");
  console.log(`  usable history budget : ${USABLE_HISTORY_TOKENS.toLocaleString()} tokens ` +
    `(${WINDOW_TOKENS.toLocaleString()} window − ${FIXED_OVERHEAD_TOKENS.toLocaleString()} overhead)`);
  console.log(`  threads over budget   : ${overflow}/${threads.length} ` +
    `(${((overflow / threads.length) * 100).toFixed(0)}%) — these NEED summary+vector memory`);
  console.log(`  threads resumed >1 day: ${resumedOverDay}/${threads.length} ` +
    `(${((resumedOverDay / threads.length) * 100).toFixed(0)}%) — long-lived, memory matters most here`);
  console.log("-".repeat(56));
  console.log("\nNote: token estimate is chars/4, not a real tokenizer. Treat the");
  console.log("distribution as directional. The live `message_sent` event gives the");
  console.log("real post-launch numbers per chat_id.\n");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
