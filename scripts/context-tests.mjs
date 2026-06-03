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
// cleans them up. Requires an active persona (the suite checks persona
// injection) — both the test character and a persona are auto-provisioned for
// the test user on first run, so the suite is self-contained.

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

// Self-provision the suite's preconditions for a fresh test user: the test
// character (per-user, lives in the user's ST account) and an active persona
// (every test asserts persona injection). Idempotent — existing ones are kept.
async function ensureFixtures() {
  // Probe with a bogus chatId: "Character not found" → must create; any other
  // 404 ("Chat session not found") means the character is already there.
  const probe = await loobFetch(`/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ characterId: CHAR, chatId: "precheck-nonexistent", dryRun: true }),
  });
  const probeBody = await probe.text();
  if (!probe.ok && probeBody.includes("Character not found")) {
    const form = new FormData();
    form.set(
      "payload",
      JSON.stringify({
        name: CHAR,
        description: "A stern but warm private tutor with sharp grey eyes and an encyclopaedic memory.",
        personality: "patient, dry-witted, exacting",
        scenario: "A quiet study lined with bookshelves; evening tutoring sessions over tea.",
        firstMessage: "*She looks up from her ledger.* Right on time. Shall we begin?",
      })
    );
    const res = await loobFetch(`/api/characters/create`, { method: "POST", body: form });
    if (!res.ok) throw new Error(`character create -> ${res.status} ${await res.text()}`);
    const { characterId } = await res.json();
    if (characterId !== CHAR) {
      throw new Error(`expected character id "${CHAR}", got "${characterId}" — clean up duplicates`);
    }
  }

  const store = await (await loobFetch("/api/personas")).json();
  if (!store.activeId) {
    let persona = (store.personas ?? []).find((p) => p.name === "Mira");
    if (!persona) {
      const res = await loobFetch("/api/personas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Mira",
          title: "student",
          description: "A curious student named Mira — eager, quick, and easily sidetracked.",
        }),
      });
      if (!res.ok) throw new Error(`persona create -> ${res.status} ${await res.text()}`);
      persona = (await res.json()).persona;
    }
    const act = await loobFetch("/api/personas/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activeId: persona.id }),
    });
    if (!act.ok) throw new Error(`persona activate -> ${act.status}`);
  }
}

async function main() {
  // Authenticate a test user and scope all paths/requests to them.
  const session = await bootstrapTestSession();
  loobFetch = session.loobFetch;
  stFetch = session.stFetch;
  CHATS_DIR = path.join(process.cwd(), "data", "users", session.userId, "chats");
  await fs.mkdir(CHATS_DIR, { recursive: true });
  await ensureFixtures();

  const SUMMARY_ID = "test-ctx-summary";
  const RECALL_ID = "test-ctx-recall";
  const PIVOT_ID = "test-ctx-pivot";
  const REAL_ID = "test-ctx-real"; // plain mid-length chat, no summary

  try {
    // Pre-clean: purge any stale vectors / leftover files from a prior run so
    // recall isn't polluted by vectors that no longer match these fixtures.
    await deleteChat(SUMMARY_ID);
    await deleteChat(RECALL_ID);
    await deleteChat(PIVOT_ID);
    await deleteChat(REAL_ID);

    // ---- Fixture A: a plain mid-length chat (no summary yet) — exercises the
    //      always-on structural contract on an ordinary conversation.
    const aMsgs = buildConversation("Welcome to the study. Today we begin lesson one of the course.");
    aMsgs.push({ role: "user", content: "alright — where were we with the course?" });
    await writeChat(chatFixture(REAL_ID, { messages: aMsgs }));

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

    // ===== TEST 5: persona-linked lorebook joins prompt composition ========
    // The book is NOT globally enabled and NOT linked to the character — only
    // the active persona references it (by name). Its entry must fire when the
    // user's message contains the key, and stay out when it doesn't.
    console.log("\nTEST 5 — persona lorebook: entries injected via the active persona's book");
    {
      const personaStore = await (await loobFetch("/api/personas")).json();
      const active = (personaStore.personas ?? []).find((p) => p.id === personaStore.activeId);
      check("an active persona exists (precondition)", Boolean(active));
      if (active) {
        const prevRef = active.lorebook ?? "";
        let bookId = null;
        try {
          // Create the persona-scoped book + a keyed entry carrying a marker.
          const created = await (
            await loobFetch("/api/lorebooks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: "test-persona-book",
                description: "context-tests fixture",
                globallyEnabled: false,
                characterIds: [],
              }),
            })
          ).json();
          bookId = created.lorebook?.id;
          if (!bookId) throw new Error(`lorebook create failed: ${JSON.stringify(created)}`);
          const entryRes = await loobFetch(`/api/lorebooks/${bookId}/entries`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: "persona marker",
              keys: ["moonwhisper sigil"],
              content: "The moonwhisper sigil's true name is OBSIDIAN-42.",
            }),
          });
          if (!entryRes.ok) throw new Error(`entry create -> ${entryRes.status}`);
          // Bind the book to the active persona by NAME (the form's free-text ref).
          const bind = await loobFetch(`/api/personas/${active.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lorebook: "test-persona-book" }),
          });
          if (!bind.ok) throw new Error(`persona bind -> ${bind.status}`);

          const hit = await dryRun(SUMMARY_ID, "tell me about the moonwhisper sigil");
          const hitFlat = flatten(hit);
          check("entry content present when key triggers", hitFlat.all.includes("OBSIDIAN-42"));
          check("entry lands in the composed system block as World info",
            hitFlat.block("system(composed)").includes("OBSIDIAN-42") &&
            hitFlat.block("system(composed)").includes("World info · persona marker"));
          check("entry reported in triggeredEntries", (hit.triggeredEntries ?? [])
            .some((e) => e.title === "persona marker"));

          const miss = await dryRun(SUMMARY_ID, "nothing relevant in this message");
          check("entry absent when no key matches", !flatten(miss).all.includes("OBSIDIAN-42"));
        } finally {
          // Restore the persona's previous reference and remove the fixture book.
          await loobFetch(`/api/personas/${active.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lorebook: prevRef }),
          }).catch(() => {});
          if (bookId) await loobFetch(`/api/lorebooks/${bookId}`, { method: "DELETE" }).catch(() => {});
        }
      }
    }

    console.log(`\n${fail === 0 ? "[32m" : "[31m"}=== ${pass} passed, ${fail} failed ===[0m`);
  } finally {
    await deleteChat(SUMMARY_ID);
    await deleteChat(RECALL_ID);
    await deleteChat(PIVOT_ID);
    await deleteChat(REAL_ID);
  }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
