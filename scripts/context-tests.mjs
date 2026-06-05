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
//
// The test user must have role=admin: TESTS 6/7 toggle jailbreak/preferCard
// settings, which are admin-only instance keys (a non-admin PUT silently drops
// them and reads them back redacted). Promote once per environment:
//   docker exec loob-postgres psql -U loob -d loob \
//     -c "update \"user\" set role='admin' where email='loob-test@local.dev';"

import { promises as fs } from "fs";
import path from "path";
import { bootstrapTestSession } from "./test-auth.mjs";
// Reference tokenizers for TEST 9 — the same libraries the server uses, driven
// independently here so the test verifies the full wiring (model → tokenizer
// selection → API → count), with hardcoded known values guarding accuracy.
import { Tiktoken } from "js-tiktoken/lite";
import o200kRanks from "js-tiktoken/ranks/o200k_base";
import cl100kRanks from "js-tiktoken/ranks/cl100k_base";
import llama3Tokenizer from "llama3-tokenizer-js";
import mistralTokenizer from "mistral-tokenizer-js";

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

async function dryRun(chatId, message, characterId = CHAR) {
  const res = await loobFetch(`/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ characterId, chatId, message, dryRun: true }),
  });
  if (!res.ok) throw new Error(`dryRun ${chatId} -> ${res.status} ${await res.text()}`);
  return res.json();
}

async function getSettings() {
  const res = await loobFetch("/api/settings");
  if (!res.ok) throw new Error(`settings GET -> ${res.status}`);
  return (await res.json()).settings;
}

async function putSettings(partial) {
  const res = await loobFetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(partial),
  });
  if (!res.ok) throw new Error(`settings PUT -> ${res.status} ${await res.text()}`);
}

/** Flatten the composed prompt into one searchable string + a source set. */
function flatten(r) {
  const all = (r.messages ?? []).map((m) => m.content).join("\n");
  const sources = new Set((r.messages ?? []).map((m) => m.source.replace(/:.*$/, "")));
  const block = (src) => (r.messages ?? []).find((m) => m.source === src)?.content ?? "";
  return { all, sources, block };
}

function chatFixture(id, { messages, summary = "", summarisedThrough = 0, vectorIndexedThrough = 0, characterId = CHAR }) {
  const now = Date.now();
  return {
    id,
    characterId,
    title: id,
    messages: messages.map((m, i) => ({
      role: m.role,
      content: m.content,
      at: now + i,
      // ST-style swipes: carried through verbatim when a fixture supplies them.
      ...(m.swipes ? { swipes: m.swipes, swipe_id: m.swipe_id } : {}),
    })),
    summary,
    summarisedThrough,
    vectorIndexedThrough,
    createdAt: now,
    updatedAt: now,
  };
}

async function writeChat(fixture) {
  await fs.writeFile(path.join(CHATS_DIR, `${fixture.id}.json`), JSON.stringify(fixture, null, 2));
  // deleteChat() soft-deletes via the API, which lands the id in the user's
  // deleted-chats.json trash registry — and a trashed id 404s on direct GETs
  // forever after. Un-trash recreated fixtures so re-runs start clean.
  const trashPath = path.join(CHATS_DIR, "..", "deleted-chats.json");
  try {
    const trash = JSON.parse(await fs.readFile(trashPath, "utf-8"));
    if (Array.isArray(trash.deletedIds) && trash.deletedIds.includes(fixture.id)) {
      trash.deletedIds = trash.deletedIds.filter((id) => id !== fixture.id);
      await fs.writeFile(trashPath, JSON.stringify(trash, null, 2));
    }
  } catch {
    /* no registry yet — nothing to clean */
  }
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

    // ===== TEST 6: card prompt fields — PHI, character note, system override
    // SillyTavern parity: the card's system_prompt replaces the global system
    // prompt ({{original}} expands to it), post_history_instructions takes the
    // end-of-conversation jailbreak slot, and depth_prompt (Character's Note)
    // injects at its configured depth/role. The "prefer card prompts" setting
    // (default on) gates the system/PHI overrides — not the note.
    console.log("\nTEST 6 — card prompt fields: PHI, character note, system override");
    const CARD_CHAR = "CardTester";
    const CARD_ID = "test-ctx-cardfields";
    {
      const orig = await getSettings();
      const restore = {
        jailbreakPrompt: orig.jailbreakPrompt,
        jailbreakEnabled: orig.jailbreakEnabled,
        preferCardPrompts: orig.preferCardPrompts,
      };
      // The global system prompt's macro-free prefix — used to assert the
      // {{original}} interpolation embedded it (macros get templated later).
      const globalSysNeedle = orig.systemPrompt.split("{{")[0].trim();
      try {
        await putSettings({ preferCardPrompts: true, jailbreakEnabled: false });

        // Fresh card-field character (delete leftovers from a prior run first).
        await loobFetch(`/api/characters/${CARD_CHAR}`, { method: "DELETE" }).catch(() => {});
        const form = new FormData();
        form.set(
          "payload",
          JSON.stringify({
            name: CARD_CHAR,
            description: "A test card carrying every prompt-override field.",
            personality: "methodical",
            scenario: "A bare test chamber.",
            firstMessage: "*The tester boots up.* Ready.",
            systemPrompt: "CARD-SYS-OVERRIDE: obey the card. {{original}}",
            postHistoryInstructions: "CARD-PHI-MARKER: keep the card's voice.",
            depthPrompt: { prompt: "NOTE-MARKER: speak in riddles.", depth: 2, role: "assistant" },
          })
        );
        const created = await loobFetch(`/api/characters/create`, { method: "POST", body: form });
        if (!created.ok) throw new Error(`card character create -> ${created.status} ${await created.text()}`);
        const { characterId } = await created.json();
        if (characterId !== CARD_CHAR) throw new Error(`expected id "${CARD_CHAR}", got "${characterId}"`);

        await writeChat(
          chatFixture(CARD_ID, {
            characterId: CARD_CHAR,
            messages: [
              { role: "character", content: "Ready when you are." },
              { role: "user", content: "Let's begin the calibration." },
              { role: "character", content: "Calibration step one is done." },
              { role: "user", content: "Good — proceed to step two." },
              { role: "character", content: "Step two complete." },
              { role: "user", content: "What comes next?" },
            ],
          })
        );

        // --- (a)(c)(d): card PHI + note + system override, no global jailbreak.
        {
          const r = await dryRun(CARD_ID, undefined, CARD_CHAR);
          const msgs = r.messages ?? [];
          const sys = msgs.find((m) => m.source === "system(composed)")?.content ?? "";
          check("(d) card system_prompt takes the global slot (override leads the system message)",
            sys.startsWith("CARD-SYS-OVERRIDE"));
          check("(d) {{original}} expanded to the global system prompt inside the card text",
            globalSysNeedle.length > 10 && sys.includes(globalSysNeedle) &&
            sys.indexOf("CARD-SYS-OVERRIDE") < sys.indexOf(globalSysNeedle));

          const noteIdx = msgs.findIndex((m) => m.source === "character.characterNote@depth");
          const lastHistIdx = msgs.reduce((acc, m, i) => (m.source.startsWith("history") ? i : acc), -1);
          const histAfterNote = msgs.filter((m, i) => i > noteIdx && m.source.startsWith("history")).length;
          check("(c) character note injected", noteIdx !== -1);
          check("(c) note carries its configured role (assistant)", msgs[noteIdx]?.role === "assistant");
          check("(c) note sits at its configured depth (2 history turns below it)",
            histAfterNote === 2, `history after note=${histAfterNote}`);

          const phiIdx = msgs.findIndex((m) => m.source === "character.postHistoryInstructions");
          check("(a) card PHI present in the composed list", phiIdx !== -1);
          check("(a) PHI is the final message (after history, depth injections, continuity)",
            phiIdx === msgs.length - 1 && phiIdx > lastHistIdx && phiIdx > noteIdx);
          check("(a) PHI rides the end slot as a user-role nudge (ST parity)",
            msgs[phiIdx]?.role === "user" && msgs[phiIdx]?.content.includes("CARD-PHI-MARKER"));
          check("(a) PHI tokens counted in the budget (estimate covers final list)",
            r.budget.estimatedTokens > 0 && r.budget.droppedForBudget === 0);
        }

        // --- (b): a global jailbreak written with {{original}} embeds the card PHI.
        {
          await putSettings({ jailbreakEnabled: true, jailbreakPrompt: "JB-WRAP {{original}} JB-TAIL" });
          const r = await dryRun(CARD_ID, undefined, CARD_CHAR);
          const last = (r.messages ?? [])[(r.messages ?? []).length - 1] ?? {};
          check("(b) {{original}} in the global jailbreak replaced by the card PHI",
            last.content === "JB-WRAP CARD-PHI-MARKER: keep the card's voice. JB-TAIL",
            `got: ${JSON.stringify(last.content)}`);
          check("(b) merged slot is annotated as jailbreak+PHI",
            last.source === "settings.jailbreakPrompt+character.postHistoryInstructions");
        }

        // --- (f): prefer-card-prompts OFF disables the system/PHI overrides.
        {
          await putSettings({ preferCardPrompts: false, jailbreakEnabled: false });
          const r = await dryRun(CARD_ID, undefined, CARD_CHAR);
          const { all, sources, block } = flatten(r);
          const sys = block("system(composed)");
          check("(f) card system override disabled — global system prompt leads",
            !sys.includes("CARD-SYS-OVERRIDE") && sys.startsWith(globalSysNeedle.slice(0, 20)));
          check("(f) card PHI disabled — no PHI marker anywhere",
            !all.includes("CARD-PHI-MARKER") && !sources.has("character.postHistoryInstructions"));
          check("(f) character note is NOT gated by the toggle (ST parity)",
            sources.has("character.characterNote@depth"));
        }
      } finally {
        await putSettings(restore).catch(() => {});
        await deleteChat(CARD_ID);
        await loobFetch(`/api/characters/${CARD_CHAR}`, { method: "DELETE" }).catch(() => {});
      }
    }

    // ===== TEST 7: regression guard — a card with NO prompt fields ==========
    // composes identically whether the toggle is on or off, with none of the
    // new sources present. Proves the new code paths are inert for the
    // overwhelming majority of cards.
    console.log("\nTEST 7 — regression guard: no-field card unaffected by the new paths");
    {
      const orig = await getSettings();
      try {
        await putSettings({ preferCardPrompts: true, jailbreakEnabled: false });
        const on = await dryRun(REAL_ID);
        await putSettings({ preferCardPrompts: false });
        const off = await dryRun(REAL_ID);
        check("(e) composed messages byte-identical with toggle on vs off",
          JSON.stringify(on.messages) === JSON.stringify(off.messages));
        const sources = new Set((on.messages ?? []).map((m) => m.source));
        check("(e) no card-field sources appear for a card without them",
          !sources.has("character.systemPrompt") &&
          !sources.has("character.postHistoryInstructions") &&
          !sources.has("character.characterNote@depth"));
        check("(e) global system prompt still leads the system message",
          (on.messages ?? [])[0]?.content.length > 0 &&
          (on.messages ?? [])[0]?.source === "system(composed)");
      } finally {
        await putSettings({
          jailbreakPrompt: orig.jailbreakPrompt,
          jailbreakEnabled: orig.jailbreakEnabled,
          preferCardPrompts: orig.preferCardPrompts,
        }).catch(() => {});
      }
    }

    // ===== TEST 8: response swipes — composition sees ONLY the active swipe =
    // An assistant message stores alternatives as swipes[] + swipe_id (ST
    // naming) with content always mirroring the active one. The PATCH route
    // switches/appends swipes; the composed prompt must carry the active text
    // and never the inactive ones; swipe-mode compose (regeneration) must drop
    // the reply being re-rolled entirely.
    console.log("\nTEST 8 — swipes: only the ACTIVE swipe enters the composed prompt");
    const SWIPE_ID = "test-ctx-swipes";
    {
      await deleteChat(SWIPE_ID);
      await writeChat(
        chatFixture(SWIPE_ID, {
          messages: [
            { role: "character", content: "*She looks up.* Right on time. Shall we begin?" },
            { role: "user", content: "Before we start — give me today's watchword." },
            {
              role: "character",
              content: "SWIPE-B: today's watchword is BERYL-2.",
              swipes: [
                "SWIPE-A: today's watchword is AGATE-1.",
                "SWIPE-B: today's watchword is BERYL-2.",
              ],
              swipe_id: 1,
            },
          ],
        })
      );
      const patch = (body) =>
        loobFetch(`/api/chat-sessions/${SWIPE_ID}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

      // (a) active swipe in, inactive out.
      {
        const r = await dryRun(SWIPE_ID);
        const hist = (r.messages ?? [])
          .filter((m) => m.source.startsWith("history"))
          .map((m) => m.content)
          .join("\n");
        check("(a) active swipe text composed into history", hist.includes("BERYL-2"));
        check("(a) inactive swipe text absent from the entire prompt",
          !flatten(r).all.includes("AGATE-1"));
      }

      // (b) PATCH selectSwipe switches the active one — composition follows.
      {
        const res = await patch({ selectSwipe: { index: 2, swipeId: 0 } });
        check("(b) PATCH selectSwipe accepted", res.ok, `status=${res.status}`);
        const r = await dryRun(SWIPE_ID);
        const { all } = flatten(r);
        check("(b) newly selected swipe is composed", all.includes("AGATE-1"));
        check("(b) previously active swipe is gone", !all.includes("BERYL-2"));
      }

      // (c) PATCH addSwipe appends + activates; storage keeps ST naming with
      //     content mirroring the active swipe.
      {
        const res = await patch({
          addSwipe: { index: 2, content: "SWIPE-C: today's watchword is CITRINE-3." },
        });
        check("(c) PATCH addSwipe accepted", res.ok, `status=${res.status}`);
        const stored = (await (await loobFetch(`/api/chat-sessions/${SWIPE_ID}`)).json()).chat;
        const msg = stored.messages[2];
        check("(c) swipes persisted as array + active index (swipes / swipe_id)",
          Array.isArray(msg.swipes) && msg.swipes.length === 3 && msg.swipe_id === 2 &&
          msg.content === msg.swipes[2]);
        check("(c) pre-swipe messages untouched (no swipe fields added)",
          stored.messages[1].swipes === undefined && stored.messages[1].swipe_id === undefined);
        const r = await dryRun(SWIPE_ID);
        const { all } = flatten(r);
        check("(c) only the newly added swipe is composed",
          all.includes("CITRINE-3") && !all.includes("AGATE-1") && !all.includes("BERYL-2"));
      }

      // (d) swipe-mode compose (what regeneration sends to the model) drops the
      //     reply being re-rolled — no version of it may leak into the prompt.
      {
        const res = await loobFetch(`/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId: CHAR, chatId: SWIPE_ID, swipe: true, dryRun: true }),
        });
        check("(d) swipe-mode dry run accepted", res.ok, `status=${res.status}`);
        const { all } = flatten(await res.json());
        check("(d) regeneration prompt contains NO version of the swiped reply",
          !all.includes("AGATE-1") && !all.includes("BERYL-2") && !all.includes("CITRINE-3"));
        check("(d) earlier turns still composed verbatim",
          all.includes("give me today's watchword"));
      }
      await deleteChat(SWIPE_ID);
    }

    // ===== TEST 9: real tokenizers — accuracy + model-driven selection ======
    // /api/tokens counts under an explicit model (or the active connection's);
    // the composer's budget reports which tokenizer produced its counts. Both
    // are compared against the reference libraries loaded directly above, plus
    // a hardcoded cl100k value so a broken vocab can't self-validate.
    console.log("\nTEST 9 — tokenizer: per-model accuracy and selection follows the model");
    {
      const SAMPLES = [
        "tiktoken is great!",
        "Hello, world!",
        `*She tilts her head, eyes glinting.* "A friend, if you'll have one."`,
      ];
      const countApi = async (texts, model) => {
        const res = await loobFetch("/api/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texts, ...(model ? { model } : {}) }),
        });
        if (!res.ok) throw new Error(`/api/tokens -> ${res.status} ${await res.text()}`);
        return res.json();
      };
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

      // (a) OpenAI o200k — provider-prefixed id resolves like the bare model.
      {
        const o200k = new Tiktoken(o200kRanks);
        const expected = SAMPLES.map((t) => o200k.encode(t).length);
        const r = await countApi(SAMPLES, "openai/gpt-4o-mini");
        check("(a) gpt-4o (OpenRouter-prefixed) selects o200k_base",
          r.tokenizer === "o200k_base" && r.exact === true, `tokenizer=${r.tokenizer}`);
        check("(a) o200k counts exact", same(r.counts, expected),
          `got ${JSON.stringify(r.counts)} want ${JSON.stringify(expected)}`);
        check("(a) context limit known for gpt-4o", r.contextLimit === 128000,
          `contextLimit=${r.contextLimit}`);
      }

      // (b) OpenAI cl100k — including the canonical hardcoded reference value.
      {
        const cl100k = new Tiktoken(cl100kRanks);
        const expected = SAMPLES.map((t) => cl100k.encode(t).length);
        const r = await countApi(SAMPLES, "gpt-4");
        check("(b) gpt-4 selects cl100k_base", r.tokenizer === "cl100k_base", `tokenizer=${r.tokenizer}`);
        check("(b) cl100k counts exact", same(r.counts, expected));
        check("(b) hardcoded accuracy: 'tiktoken is great!' = 6 tokens (cl100k)",
          r.counts[0] === 6, `got ${r.counts[0]}`);
      }

      // (c) Mistral SentencePiece.
      {
        const expected = SAMPLES.map((t) => mistralTokenizer.encode(t, false, true).length);
        const r = await countApi(SAMPLES, "mistralai/mistral-7b-instruct");
        check("(c) mistral selects the SentencePiece tokenizer",
          r.tokenizer === "mistral" && r.exact === true, `tokenizer=${r.tokenizer}`);
        check("(c) mistral counts exact", same(r.counts, expected),
          `got ${JSON.stringify(r.counts)} want ${JSON.stringify(expected)}`);
      }

      // (d) Llama 3 BPE.
      {
        const expected = SAMPLES.map(
          (t) => llama3Tokenizer.encode(t, { bos: false, eos: false }).length
        );
        const r = await countApi(SAMPLES, "meta-llama/llama-3.1-70b-instruct");
        check("(d) llama-3.x selects the llama3 tokenizer", r.tokenizer === "llama3",
          `tokenizer=${r.tokenizer}`);
        check("(d) llama3 counts exact", same(r.counts, expected));
      }

      // (e) Unknown model — graceful char/4 fallback, flagged inexact.
      {
        const r = await countApi(["abcdefgh", ""], "totally-unknown-model-9000");
        check("(e) unknown model falls back to the heuristic",
          r.tokenizer === "heuristic" && r.exact === false, `tokenizer=${r.tokenizer}`);
        check("(e) heuristic is ceil(len/4), empty = 0",
          r.counts[0] === 2 && r.counts[1] === 0, `got ${JSON.stringify(r.counts)}`);
      }

      // (f) No explicit model — selection follows the ACTIVE CONNECTION.
      {
        const settings = await getSettings();
        const r = await countApi(["Hello, world!"]);
        check("(f) /api/tokens defaults to the active connection's model",
          r.model === settings.connection.model,
          `got ${r.model}, connection has ${settings.connection.model}`);
      }

      // (g) The COMPOSER's budget math uses the connection's tokenizer too —
      //     and the live context meter endpoint agrees with it.
      {
        const orig = await getSettings();
        try {
          await putSettings({ connection: { model: "gpt-4o-mini" } });
          const r = await dryRun(REAL_ID);
          check("(g) dry-run budget counted with o200k_base for a gpt-4o connection",
            r.budget.tokenizer === "o200k_base", `tokenizer=${r.budget.tokenizer}`);
          check("(g) budget estimate present and positive", r.budget.estimatedTokens > 0);

          const ctxRes = await loobFetch("/api/tokens/context", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ characterId: CHAR, chatId: REAL_ID, draft: "one more question" }),
          });
          check("(g) /api/tokens/context responds", ctxRes.ok, `status=${ctxRes.status}`);
          const ctx = await ctxRes.json();
          const windowTokens = ctx.modelContextLimit ?? ctx.budgetLimit;
          check("(g) context meter exact under gpt-4o and consistent",
            ctx.exact === true &&
            ctx.total > 0 &&
            ctx.remaining === Math.max(0, windowTokens - ctx.total - ctx.reservedReply),
            `total=${ctx.total} remaining=${ctx.remaining} window=${windowTokens}`);
          check("(g) draft adds tokens to the meter", await (async () => {
            const bare = await (await loobFetch("/api/tokens/context", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ characterId: CHAR, chatId: REAL_ID }),
            })).json();
            return ctx.total > bare.total;
          })());
        } finally {
          await putSettings({ connection: { model: orig.connection.model } }).catch(() => {});
        }
      }
    }

    // ===== TEST 10: hidden messages + continue mode =========================
    // ST parity: a message flagged hidden (exclude from prompt) stays in the
    // chat but is invisible to composition; continue mode composes the FULL
    // history (last reply included) and rides a final user-role nudge telling
    // the model to extend that reply in place.
    console.log("\nTEST 10 — hidden messages excluded; continue nudges the last reply");
    const HIDDEN_ID = "test-ctx-hidden";
    {
      await deleteChat(HIDDEN_ID);
      await writeChat(
        chatFixture(HIDDEN_ID, {
          messages: [
            { role: "character", content: "*She looks up.* Right on time. Shall we begin?" },
            { role: "user", content: "First, an aside: the off-record codeword is GARNET-5." },
            { role: "character", content: "Noted — GARNET-5 stays between us." },
            { role: "user", content: "Now, back to the lesson plan please." },
            { role: "character", content: "Very well. Lesson one begins with posture and" },
          ],
        })
      );
      const patch = (body) =>
        loobFetch(`/api/chat-sessions/${HIDDEN_ID}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

      // (a) PATCH setHidden flags the message; storage carries hidden: true.
      {
        const r1 = await patch({ setHidden: { index: 1, hidden: true } });
        const r2 = await patch({ setHidden: { index: 2, hidden: true } });
        check("(a) PATCH setHidden accepted", r1.ok && r2.ok, `status=${r1.status}/${r2.status}`);
        const stored = (await (await loobFetch(`/api/chat-sessions/${HIDDEN_ID}`)).json()).chat;
        check("(a) hidden flag persisted on both turns",
          stored.messages[1].hidden === true && stored.messages[2].hidden === true);
      }

      // (b) hidden turns are excluded from the composed prompt; visible ones stay.
      {
        const r = await dryRun(HIDDEN_ID);
        const { all } = flatten(r);
        check("(b) hidden turns absent from the entire prompt", !all.includes("GARNET-5"));
        check("(b) visible turns still composed verbatim",
          all.includes("back to the lesson plan") && all.includes("posture"));
        check("(b) budget counts only visible turns", r.budget.includedHistory === 3,
          `includedHistory=${r.budget.includedHistory}`);
      }

      // (c) un-hiding brings the text back.
      {
        await patch({ setHidden: { index: 1, hidden: false } });
        const r = await dryRun(HIDDEN_ID);
        check("(c) un-hidden turn re-enters the prompt", flatten(r).all.includes("GARNET-5"));
      }

      // (d) continue mode: full history (last reply included) + final nudge.
      {
        const res = await loobFetch(`/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId: CHAR, chatId: HIDDEN_ID, continue: true, dryRun: true }),
        });
        check("(d) continue-mode dry run accepted", res.ok, `status=${res.status}`);
        const r = await res.json();
        const msgs = r.messages ?? [];
        const last = msgs[msgs.length - 1] ?? {};
        check("(d) continue nudge is the FINAL user-role message",
          last.source === "composer.continueNudge" && last.role === "user",
          `last source=${last.source}`);
        const lastHist = msgs.filter((m) => m.source.startsWith("history")).pop() ?? {};
        check("(d) the reply being continued IS composed (assistant, last in history)",
          lastHist.role === "assistant" && (lastHist.content ?? "").includes("posture"));
      }

      // (e) invalid mode combinations rejected.
      {
        const both = await loobFetch(`/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId: CHAR, chatId: HIDDEN_ID, continue: true, swipe: true, dryRun: true }),
        });
        check("(e) continue+swipe rejected", both.status === 400, `status=${both.status}`);
        const withMsg = await loobFetch(`/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId: CHAR, chatId: HIDDEN_ID, continue: true, message: "hi", dryRun: true }),
        });
        check("(e) continue+message rejected", withMsg.status === 400, `status=${withMsg.status}`);
        // Continuing a hidden last reply makes no sense — the model can't see it.
        await patch({ setHidden: { index: 4, hidden: true } });
        const hiddenLast = await loobFetch(`/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId: CHAR, chatId: HIDDEN_ID, continue: true, dryRun: true }),
        });
        check("(e) continuing a hidden reply rejected", hiddenLast.status === 400,
          `status=${hiddenLast.status}`);
      }
      await deleteChat(HIDDEN_ID);
    }

    console.log(`\n${fail === 0 ? "[32m" : "[31m"}=== ${pass} passed, ${fail} failed ===[0m`);
  } finally {
    await deleteChat(SUMMARY_ID);
    await deleteChat(RECALL_ID);
    await deleteChat(PIVOT_ID);
    await deleteChat(REAL_ID);
    await deleteChat("test-ctx-swipes");
    await deleteChat("test-ctx-hidden");
  }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
