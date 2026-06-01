// Context-integrity tests for loob.
//
// These do NOT grade the model's words (that needs a live LLM). They verify the
// deterministic *context contract* loob controls: on every turn the composed
// prompt must carry what keeps the character in role and stops it forgetting —
//   1. character definition (won't break character),
//   2. the user's persona (won't forget who it's talking to),
//   3. the scene/scenario (won't forget the setting),
//   4. recent turns verbatim (won't forget recent messages),
//   5. older events that aged out — via the running summary OR vector recall
//      (the "said lesson one, then forgot lesson two" failure mode).
//
// Run the dev server with the inspector on:
//   LOOB_PROMPT_INSPECTOR=1 npm run dev
//   node scripts/context-tests.mjs
//
// It creates throwaway chat fixtures for character "Mrs", exercises them, and
// cleans them up. Requires an active persona (the suite checks persona injection).

import { promises as fs } from "fs";
import path from "path";
import { bootstrapTestSession } from "./test-auth.mjs";

const CHAR = process.env.TEST_CHARACTER ?? "Mrs";
// Set by bootstrap() in main(): an authenticated test session + its per-user
// chats dir. All loob/ST requests now require auth (multi-user).
let loobFetch, stFetch, CHATS_DIR;

// Seed the vector store directly (matching loob's collection id = chat id and
// speaker-prefixed text), so the chat's LAST message stays the real user
// question — firing a non-dry turn to index would append a junk turn that
// pollutes the recall query.
async function stVectorInsert(collectionId, items) {
  const res = await stFetch(`/api/vector/insert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ collectionId, source: "transformers", items }),
  });
  if (!res.ok) throw new Error(`ST insert -> ${res.status}`);
}

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  [32m✓[0m ${name}`);
  } else {
    fail++;
    console.log(`  [31m✗ ${name}[0m${detail ? ` — ${detail}` : ""}`);
  }
}

async function dryRun(chatId, message) {
  const res = await loobFetch(`/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ characterId: CHAR, chatId, message, dryRun: true }),
  });
  if (!res.ok) throw new Error(`dryRun ${chatId} -> ${res.status} ${await res.text()}`);
  return res.json();
}

/** Flatten the composed prompt into one searchable string + a source set. */
function flatten(r) {
  const all = (r.messages ?? []).map((m) => m.content).join("\n");
  const sources = new Set((r.messages ?? []).map((m) => m.source.replace(/:.*$/, "")));
  const block = (src) => (r.messages ?? []).find((m) => m.source === src)?.content ?? "";
  return { all, sources, block };
}

function chatFixture(id, { messages, summary = "", summarisedThrough = 0, vectorIndexedThrough = 0 }) {
  const now = Date.now();
  return {
    id,
    characterId: CHAR,
    title: id,
    messages: messages.map((m, i) => ({ role: m.role, content: m.content, at: now + i })),
    summary,
    summarisedThrough,
    vectorIndexedThrough,
    createdAt: now,
    updatedAt: now,
  };
}

async function writeChat(fixture) {
  await fs.writeFile(path.join(CHATS_DIR, `${fixture.id}.json`), JSON.stringify(fixture, null, 2));
}
async function deleteChat(id) {
  // DELETE purges the vector collection too; then remove the file from disk.
  await loobFetch(`/api/chat-sessions/${id}`, { method: "DELETE" }).catch(() => {});
  await fs.rm(path.join(CHATS_DIR, `${id}.json`), { force: true }).catch(() => {});
}

// A long conversation: msg 0 carries the marker, then DIVERSE off-topic small
// talk (so filler doesn't cluster), so an aged-out marker is genuinely the only
// relevant match for an on-topic recall query. The caller appends the on-topic
// closing turns (which form the recall query, like a real conversation).
const TOPICS = [
  "the rainy weather lately", "a recipe for lentil soup", "weekend hiking plans",
  "an old detective movie", "yesterday's football score", "repotting a fern",
  "a catchy new song", "the slow morning commute", "switching to oat milk",
  "a sci-fi novel they read",
];
function buildConversation(markerLine) {
  const msgs = [{ role: "character", content: markerLine }];
  for (let i = 1; i <= 20; i++) {
    const t = TOPICS[i % TOPICS.length];
    msgs.push(
      i % 2 === 1
        ? { role: "user", content: `Off-topic for a sec — what do you make of ${t}?` }
        : { role: "character", content: `*chuckles* ${t}? Honestly I have a few stray thoughts about it, nothing to do with our work.` }
    );
  }
  return msgs;
}

async function main() {
  // Authenticate a test user and scope all paths/requests to them.
  const session = await bootstrapTestSession();
  loobFetch = session.loobFetch;
  stFetch = session.stFetch;
  CHATS_DIR = path.join(process.cwd(), "data", "users", session.userId, "chats");
  await fs.mkdir(CHATS_DIR, { recursive: true });

  const SUMMARY_ID = "test-ctx-summary";
  const RECALL_ID = "test-ctx-recall";
  const PIVOT_ID = "test-ctx-pivot";
  const REAL_ID = "0a1d866b-7f0d-4a1c-af0c-78029c5b9186"; // existing 27-msg chat

  try {
    // Pre-clean: purge any stale vectors / leftover files from a prior run so
    // recall isn't polluted by vectors that no longer match these fixtures.
    await deleteChat(SUMMARY_ID);
    await deleteChat(RECALL_ID);
    await deleteChat(PIVOT_ID);

    // ---- Fixture S: old events survive via the running SUMMARY. -----------
    const sMsgs = buildConversation("Welcome. This is lesson one. The codeword is AZURITE — never forget it.");
    sMsgs.push({ role: "character", content: "Enough small talk — back to the course we started." });
    sMsgs.push({ role: "user", content: "right, remind me — what was the codeword you gave me in lesson one?" });
    await writeChat(
      chatFixture(SUMMARY_ID, {
        messages: sMsgs,
        summary: "Story so far: the tutor and the student completed LESSON ONE, whose codeword is AZURITE. The student agreed to remember it.",
        summarisedThrough: 14, // messages 0..13 covered by summary, dropped from verbatim
      })
    );

    // ---- Fixture R: old events survive via VECTOR RECALL (summary omits it).
    const rMsgs = buildConversation("Welcome to your first session — lesson one. The secret passphrase you must never forget is ZIRCON-7.");
    rMsgs.push({ role: "character", content: "Anyway, that's enough side chatter since our very first lesson." });
    rMsgs.push({ role: "user", content: "right, can you remind me of the secret passphrase you gave me back in lesson one?" });
    await writeChat(
      chatFixture(RECALL_ID, {
        messages: rMsgs,
        // Summary deliberately does NOT mention ZIRCON-7 — only recall can surface it.
        summary: "Story so far: the tutor and student have been chatting about the course in general terms.",
        summarisedThrough: 14,
        vectorIndexedThrough: rMsgs.length, // already seeded below; don't re-index
      })
    );
    // Seed the vector store directly (speaker-prefixed, by index) so the last
    // chat message stays the real question and the recall query isn't diluted.
    await stVectorInsert(
      RECALL_ID,
      rMsgs.map((m, i) => ({
        hash: i + 1,
        index: i,
        text: `${m.role === "user" ? "Mira" : "Mrs Graves"}: ${m.content}`,
      }))
    );

    // ---- Fixture P: HYBRID recall — recent turns are off-topic, but the last
    //      user message pivots back to lesson one. The recent-window query is
    //      diluted; only the latest-message query saves it. This is the case
    //      that failed before the hybrid fix.
    const pMsgs = buildConversation("First, lesson one: the secret codeword is PYRITE-9. Commit it to memory.");
    pMsgs.push({ role: "user", content: "and what's your take on the rainy weather again?" });
    pMsgs.push({ role: "character", content: "*shrugs* still grey and drizzly — nothing to do with our course." });
    pMsgs.push({ role: "user", content: "hang on — what was the secret codeword you gave me back in lesson one?" });
    await writeChat(
      chatFixture(PIVOT_ID, {
        messages: pMsgs,
        summary: "Story so far: the tutor and student drifted into a lot of unrelated small talk.",
        summarisedThrough: 14,
        vectorIndexedThrough: pMsgs.length,
      })
    );
    await stVectorInsert(
      PIVOT_ID,
      pMsgs.map((m, i) => ({
        hash: i + 1,
        index: i,
        text: `${m.role === "user" ? "Mira" : "Mrs Graves"}: ${m.content}`,
      }))
    );

    // ===== TEST 1: structural contract on a real, summarised chat =========
    console.log("\nTEST 1 — real chat: character / persona / scene / recency always present");
    {
      const r = await dryRun(REAL_ID);
      const { all, sources, block } = flatten(r);
      const sys = block("system(composed)");
      check("character definition present (won't break character)", /description/i.test(sys));
      check("scene/scenario present", /# Scenario/.test(sys) || /scenario/i.test(sys));
      check("user persona present", /# About /.test(sys), "no persona block — is a persona active?");
      check("continuity directive present", sources.has("composer.continuity"));
      check("recent turns sent verbatim", r.budget.includedHistory > 0);
      check("nothing dropped purely to budget", r.budget.droppedForBudget === 0,
        `droppedForBudget=${r.budget.droppedForBudget}`);
      check("userName resolved to active persona", typeof r.userName === "string" && r.userName.length > 0);
    }

    // ===== TEST 2: aged-out event survives via SUMMARY ====================
    console.log("\nTEST 2 — summary path: old 'lesson one' detail not forgotten");
    {
      const r = await dryRun(SUMMARY_ID);
      const { all } = flatten(r);
      check("old messages dropped from verbatim window", r.budget.droppedAsSummarised === 14,
        `droppedAsSummarised=${r.budget.droppedAsSummarised}`);
      check("marker AZURITE NOT in verbatim history", !(r.messages ?? [])
        .filter((m) => m.source.startsWith("history"))
        .some((m) => m.content.includes("AZURITE")));
      check("marker AZURITE present via summary block", all.includes("AZURITE"));
      check("scene + persona still present", /# Scenario/.test(all) && /# About /.test(all));
    }

    // ===== TEST 3: aged-out event survives via VECTOR RECALL ==============
    console.log("\nTEST 3 — recall path: summary lost the detail, vector memory restores it");
    {
      const r = await dryRun(RECALL_ID);
      const { all, block } = flatten(r);
      check("summary does NOT contain the passphrase (isolates recall)",
        !block("chat.summary").includes("ZIRCON-7") && !r.summary?.includes("ZIRCON-7"));
      check("vector memory injected ≥1 recalled message", r.budget.memoriesInjected >= 1,
        `memoriesInjected=${r.budget.memoriesInjected}`);
      check("recalled-memory block surfaces ZIRCON-7", block("composer.memory").includes("ZIRCON-7"),
        "aged-out 'lesson one' detail was not recalled");
      check("recalled detail is in the final prompt", all.includes("ZIRCON-7"));
    }

    // ===== TEST 4: HYBRID — off-topic recent turns, on-topic pivot question =
    console.log("\nTEST 4 — hybrid recall: diluted recent context, last message pivots back");
    {
      const r = await dryRun(PIVOT_ID);
      const { all, block } = flatten(r);
      check("recent window is genuinely off-topic (dilutes the context query)",
        !block("system(composed)").includes("PYRITE-9"));
      check("vector memory injected ≥1 recalled message", r.budget.memoriesInjected >= 1,
        `memoriesInjected=${r.budget.memoriesInjected}`);
      check("hybrid recalls PYRITE-9 despite off-topic recent turns",
        block("composer.memory").includes("PYRITE-9"),
        "latest-message query did not rescue the pivot");
      check("recalled detail is in the final prompt", all.includes("PYRITE-9"));
    }

    console.log(`\n${fail === 0 ? "[32m" : "[31m"}=== ${pass} passed, ${fail} failed ===[0m`);
  } finally {
    await deleteChat(SUMMARY_ID);
    await deleteChat(RECALL_ID);
    await deleteChat(PIVOT_ID);
  }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
