// Recall & context benchmark for loob.
//
// Measures, deterministically (no model generation needed):
//   1. recall@distance — plant a unique fact N messages back, ask about it, and
//      check the composed prompt still carries it (and via which memory layer).
//   2. verbatim capacity — how many recent messages fit word-for-word at the
//      token budget, for concise vs verbose messages.
//   3. token accounting — per-source token breakdown of one assembled prompt.
//
// The behavioural step (does the MODEL use the recalled fact, stay in character)
// needs a working provider; it's attempted and reported as pending if the
// provider errors (e.g. a stale key).
//
//   LOOB_PROMPT_INSPECTOR=1 npm run dev
//   node scripts/recall-benchmark.mjs
//
// Prints a report and writes measured numbers to docs/RECALL_BENCHMARK.md
// placeholders are filled in by hand from the run.

import { promises as fs } from "fs";
import path from "path";
import { bootstrapTestSession } from "./test-auth.mjs";

const CHAR = process.env.TEST_CHARACTER ?? "Mrs";
// Set by bootstrap() in main(): an authenticated test session + per-user paths.
let loobFetch, stFetch, CHATS_DIR;

// Mirrors src/lib/tokens.ts: ~4 chars/token + 4 tokens/message framing.
const estTokens = (s) => Math.ceil((s ?? "").length / 4);
const estMsg = (s) => estTokens(s) + 4;

// Seed the store with the SAME embedding source/model loob will query with,
// else insert and query land in different vector spaces. Override via env to
// match the configured vectorMemorySource (e.g. BENCH_EMBED_SOURCE=openrouter).
const EMBED_SOURCE = process.env.BENCH_EMBED_SOURCE ?? "transformers";
const EMBED_MODEL = process.env.BENCH_EMBED_MODEL ?? "";
async function stVectorInsert(collectionId, items) {
  const body = { collectionId, source: EMBED_SOURCE, items };
  if (EMBED_MODEL) body.model = EMBED_MODEL;
  const res = await stFetch(`/api/vector/insert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`ST insert -> ${res.status} ${await res.text()}`);
}

async function dryRun(chatId) {
  const res = await loobFetch(`/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ characterId: CHAR, chatId, dryRun: true }),
  });
  if (!res.ok) throw new Error(`dryRun -> ${res.status} ${await res.text()}`);
  return res.json();
}

async function writeChat(id, messages, { summary = "", summarisedThrough = 0, vectorIndexedThrough = 0 } = {}) {
  const now = Date.now();
  await fs.writeFile(
    path.join(CHATS_DIR, `${id}.json`),
    JSON.stringify(
      {
        id, characterId: CHAR, title: id,
        messages: messages.map((m, i) => ({ role: m.role, content: m.content, at: now + i })),
        summary, summarisedThrough, vectorIndexedThrough,
        createdAt: now, updatedAt: now,
      }, null, 2
    )
  );
}
async function deleteChat(id) {
  await loobFetch(`/api/chat-sessions/${id}`, { method: "DELETE" }).catch(() => {});
  await fs.rm(path.join(CHATS_DIR, `${id}.json`), { force: true }).catch(() => {});
}

const TOPICS = ["the rainy weather", "a lentil soup recipe", "weekend hiking", "an old movie",
  "the football score", "repotting a fern", "a catchy song", "the slow commute",
  "oat milk", "a sci-fi novel", "city traffic", "a museum exhibit"];
function filler(i) {
  const t = TOPICS[i % TOPICS.length];
  return i % 2 === 1
    ? { role: "user", content: `Off-topic — what do you make of ${t}?` }
    : { role: "character", content: `*chuckles* ${t}? A few stray thoughts, nothing to do with our work, point ${i}.` };
}

// Build a chat where a unique fact sits `distance` messages before the end and
// the last message asks about it. `keepRecent` recent messages stay verbatim.
function plantedChat(distance, value, keepRecent) {
  const len = distance + 3; // marker + filler + closing question, marker `distance` from end
  const msgs = [];
  for (let i = 0; i < len - 1; i++) msgs.push(filler(i));
  const markerIdx = len - 1 - distance;
  msgs[markerIdx] = { role: "character", content: `Make a careful note: the vault code for sector ${distance} is ${value}. You'll need it later.` };
  msgs.push({ role: "user", content: `quick — what was the vault code for sector ${distance} you gave me earlier?` });
  const summarisedThrough = Math.max(0, len - keepRecent);
  return { msgs, markerIdx, summarisedThrough, len };
}

function classifyLayer(r, value) {
  const block = (src) => (r.messages ?? []).find((m) => m.source === src)?.content ?? "";
  const verbatim = (r.messages ?? []).filter((m) => m.source.startsWith("history")).some((m) => m.content.includes(value));
  const inSummary = block("system(composed)").includes(value);
  const inRecall = block("composer.memory").includes(value);
  if (verbatim) return "verbatim";
  if (inRecall) return "recall";
  if (inSummary) return "summary";
  return "MISSING";
}

async function main() {
  // Authenticate a test user and scope all paths/requests to them.
  const session = await bootstrapTestSession();
  loobFetch = session.loobFetch;
  stFetch = session.stFetch;
  CHATS_DIR = path.join(process.cwd(), "data", "users", session.userId, "chats");
  await fs.mkdir(CHATS_DIR, { recursive: true });

  const KEEP_RECENT = 12;
  const DISTANCES = [5, 15, 40, 100, 200];
  const out = { recall: [], tokenRows: null, capacity: {}, behavioural: null, total: 0 };

  try {
    // ---- recall@distance ----
    console.log("recall@distance (KEEP_RECENT verbatim = " + KEEP_RECENT + ")\n");
    console.log("  dist  agedOut  layer     found  injected");
    for (const d of DISTANCES) {
      const id = `bench-recall-${d}`;
      const value = `VAULT-${d}-${(d * 7 + 3).toString(36).toUpperCase()}`;
      await deleteChat(id);
      const { msgs, summarisedThrough } = plantedChat(d, value, KEEP_RECENT);
      await writeChat(id, msgs, {
        summary: "Story so far: the pair drifted through a lot of unrelated small talk.", // no marker
        summarisedThrough,
        vectorIndexedThrough: msgs.length,
      });
      await stVectorInsert(id, msgs.map((m, i) => ({ hash: i + 1, index: i, text: `${m.role === "user" ? "Mira" : "Mrs Graves"}: ${m.content}` })));
      const r = await dryRun(id);
      const agedOut = d >= KEEP_RECENT;
      const layer = classifyLayer(r, value);
      const found = layer !== "MISSING";
      out.recall.push({ d, agedOut, layer, found, injected: r.budget.memoriesInjected });
      console.log(`  ${String(d).padStart(4)}  ${String(agedOut).padStart(7)}  ${layer.padEnd(8)}  ${String(found).padStart(5)}  ${r.budget.memoriesInjected}`);
      await deleteChat(id);
    }

    // ---- token accounting on a representative assembled prompt (d=40) ----
    {
      const id = "bench-tokens";
      const value = "VAULT-40-XYZ";
      await deleteChat(id);
      const { msgs, summarisedThrough } = plantedChat(40, value, KEEP_RECENT);
      await writeChat(id, msgs, { summary: "Story so far: lots of small talk.", summarisedThrough, vectorIndexedThrough: msgs.length });
      await stVectorInsert(id, msgs.map((m, i) => ({ hash: i + 1, index: i, text: `${m.role === "user" ? "Mira" : "Mrs Graves"}: ${m.content}` })));
      const r = await dryRun(id);
      const groups = {};
      for (const m of r.messages ?? []) {
        const key = m.source.replace(/\(.*$/, "").replace(/:.*$/, "");
        groups[key] = (groups[key] ?? 0) + estMsg(m.content);
      }
      out.tokenRows = Object.entries(groups).sort((a, b) => b[1] - a[1]);
      out.total = r.budget.estimatedTokens;
      console.log("\ntoken accounting (assembled prompt, d=40):");
      for (const [src, t] of out.tokenRows) console.log(`  ${src.padEnd(22)} ${String(t).padStart(6)} tok`);
      console.log(`  ${"TOTAL (reported)".padEnd(22)} ${String(r.budget.estimatedTokens).padStart(6)} tok  / limit ${r.budget.limit}`);
      await deleteChat(id);
    }

    // ---- verbatim capacity: concise vs verbose, no summary, budget truncates ----
    for (const [label, chars] of [["concise(~40tok)", 160], ["verbose(~320tok)", 1280]]) {
      const id = `bench-cap-${chars}`;
      await deleteChat(id);
      const body = "x".repeat(chars);
      const msgs = Array.from({ length: 300 }, (_, i) => ({ role: i % 2 ? "character" : "user", content: `${i}: ${body}` }));
      await writeChat(id, msgs);
      const r = await dryRun(id);
      out.capacity[label] = { fit: r.budget.includedHistory, dropped: r.budget.droppedForBudget, tok: r.budget.estimatedTokens };
      console.log(`\nverbatim capacity ${label}: ${r.budget.includedHistory} msgs fit (dropped ${r.budget.droppedForBudget}), ~${r.budget.estimatedTokens} tok`);
      await deleteChat(id);
    }

    // ---- behavioural (needs a working provider) ----
    {
      const id = "bench-behaviour";
      const value = "VAULT-PROBE-9Q";
      await deleteChat(id);
      const { msgs, summarisedThrough } = plantedChat(40, value, KEEP_RECENT);
      await writeChat(id, msgs, { summary: "Story so far: small talk.", summarisedThrough, vectorIndexedThrough: msgs.length });
      await stVectorInsert(id, msgs.map((m, i) => ({ hash: i + 1, index: i, text: `${m.role === "user" ? "Mira" : "Mrs Graves"}: ${m.content}` })));
      try {
        const res = await fetch(`${LOOB}/api/chat`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId: CHAR, chatId: id, message: "so, what was that vault code for sector 40 again?" }),
        });
        const text = await res.text();
        const reply = text.includes("  LOOB_FINAL  ") ? text.split("  LOOB_FINAL  ")[1] : text;
        if (reply.includes("[error") || reply.includes("\"error\"")) {
          out.behavioural = { status: "unavailable", detail: reply.slice(0, 160) };
        } else {
          out.behavioural = { status: "ran", grounded: reply.includes(value), replyPreview: reply.slice(0, 160) };
        }
      } catch (e) {
        out.behavioural = { status: "unavailable", detail: String(e).slice(0, 160) };
      }
      console.log(`\nbehavioural: ${JSON.stringify(out.behavioural)}`);
      await deleteChat(id);
    }

    await fs.writeFile("/tmp/bench-results.json", JSON.stringify(out, null, 2));
    console.log("\nresults written to /tmp/bench-results.json");
  } finally {
    for (const d of DISTANCES) await deleteChat(`bench-recall-${d}`);
    await deleteChat("bench-tokens");
    await deleteChat("bench-cap-160");
    await deleteChat("bench-cap-1280");
    await deleteChat("bench-behaviour");
  }
}

main().catch((e) => { console.error("benchmark error:", e); process.exit(2); });
