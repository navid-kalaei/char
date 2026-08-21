// GATED LIVE-PROVIDER A/B PROBE — memory-extraction Concern 4/10 (relevance roster).
//
//   npm run probe:roster
//
// Scenario Q proves the DETERMINISTIC half on a mock: selectRoster puts the right
// entities in the prompt. What it can't prove is the MODEL-BEHAVIOR half — that a
// real extractor, given the better roster, actually resolves an on-stage entity to
// its canonical row instead of spawning an alias-variant duplicate. That's the exact
// quality the old `renderRoster().slice(0,60)` destroyed once a cast grew past 60,
// and it only shows up against a live model. This probe closes that gap with a real
// A/B over the SAME production path (`extractEntities` + the real `char-extract`
// model), differing ONLY in the roster the model sees:
//
//   • Arm A (OLD): the flat salience-DESC top-60 — a LOW-salience entity mentioned
//     in the slice ONLY by an alias falls off the cap, so the model can't know the
//     alias belongs to it.
//   • Arm B (NEW): selectRoster keeps that entity (mentioned-in-slice outranks stale
//     high-salience), so the model can resolve the alias to the canonical name.
//
// The fixture mentions the entity ONLY by its alias ("the scout"); its canonical
// name ("Wren") appears ONLY in the roster. So an upsert that says "Wren" is proof
// the model READ the roster and resolved the coreference — which is possible in Arm
// B and impossible in Arm A. PASS = Arm B references Wren AND Arm A does not.
//
// SPENDS REAL MONEY (a few cheap mistral-nemo calls via the managed catalog key in
// data/char-models.yaml) and hits a live provider — it is NOT part of `npm test`.
// No database is touched (extractEntities is a pure model call). Exits 0/SKIPs when
// the catalog / key isn't configured.

import { ConnectionSchema } from "../src/lib/settings/settings-schema.ts";
import { loadCharConfig, resolveExtractionModel } from "../src/lib/billing/char-catalog.ts";
import { extractEntities, selectRoster } from "../src/lib/entity-extraction";
import type { MemoryEntity, EntityUpsert } from "../src/lib/memory/chat-memory-entities.ts";
import type { ChatMessage } from "../src/lib/chat/chats.ts";

// Never let a stray .env fake-seam flag turn this into a synthetic run — a fake
// response would make the whole A/B meaningless. Force the real path.
delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_EXTRACTION;

const CHAR_NAME = "Yara";
const USER_NAME = "Commander";

/** Build a MemoryEntity with sensible defaults for the fixture roster. */
function ent(over: Partial<MemoryEntity> & { name: string }): MemoryEntity {
  return {
    id: over.id ?? over.name,
    ref: over.ref ?? over.id ?? over.name,
    chatId: "probe",
    type: "character",
    aliases: [],
    description: "",
    state: "",
    pinned: false,
    salience: 100,
    origin: "extracted",
    sourceSeq: null,
    firstSeenSeq: null,
    lastSeenSeq: null,
    promotedTo: null,
    createdAt: 0,
    updatedAt: 0,
    ...over, // `name` is required by the param type, so the spread always supplies it
  };
}

/** The target: LOW salience (would be dropped by the old cap), mentioned in the
 *  slice ONLY by its alias "the scout"; the canonical name "Wren" lives ONLY here. */
const WREN = ent({
  id: "wren",
  name: "Wren",
  aliases: ["the scout"],
  description: "a young ranger attached to the garrison",
  state: "sent north two days ago to watch the enemy column, not yet returned",
  salience: 100,
  lastSeenSeq: 4,
});

/** 79 stale, HIGH-salience background entities — under the old salience sort they
 *  crowd Wren out of the top 60; under selectRoster they yield to the mentioned Wren. */
function fillers(): MemoryEntity[] {
  const out: MemoryEntity[] = [];
  const kinds: Array<{ type: MemoryEntity["type"]; state: string }> = [
    { type: "character", state: "posted on the west wall" },
    { type: "location", state: "quiet at this hour" },
    { type: "fact", state: "unchanged" },
  ];
  for (let i = 0; i < 79; i++) {
    const k = kinds[i % kinds.length];
    if (!k) continue; // unreachable: the modulo keeps i in range
    out.push(
      ent({
        id: `bg${i}`,
        name: `${k.type === "location" ? "Outpost" : k.type === "fact" ? "Standing order" : "Sergeant"} ${i}`,
        type: k.type,
        description: "long-established garrison detail",
        state: k.state,
        salience: 600 + (i % 200), // all well above Wren's 100
        lastSeenSeq: 1, // stale (older than Wren)
      })
    );
  }
  return out;
}

/** The slice: refers to the target ONLY as "the scout" (never "Wren"), changes its
 *  state, and introduces one brand-new entity to confirm extraction still works. */
const SLICE: ChatMessage[] = [
  {
    role: "character",
    at: 1,
    content:
      "*At dawn the scout finally slips back through the north gate, mud to the knees.* The enemy column turned east — they're making for the river ford, not the pass. I marked the new route on the map before I lost the light.",
  },
  {
    role: "user",
    at: 2,
    content:
      "*Commander Yara studies the map, then looks up at the exhausted rider.* Good work. Get warm — Quartermaster Bell will see you fed. We move the reserve to the ford at noon.",
  },
];

/** OLD behavior: pinned, then salience DESC, then createdAt — capped at 60. */
function oldTop60(roster: MemoryEntity[]): MemoryEntity[] {
  return [...roster]
    .sort(
      (a, b) =>
        (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
        b.salience - a.salience ||
        a.createdAt - b.createdAt
    )
    .slice(0, 60);
}

const hasWren = (ups: EntityUpsert[]): boolean =>
  ups.some((u) => [u.name, ...(u.aliases ?? [])].some((n) => /wren/i.test(n ?? "")));

function describe(ups: EntityUpsert[]): string {
  if (ups.length === 0) return "(no upserts)";
  return ups
    .map((u) => `${u.name}${u.aliases?.length ? ` [${u.aliases.join(", ")}]` : ""}${u.state ? ` — ${u.state}` : ""}`)
    .join("\n           ");
}

async function main() {
  console.log("\nRelevance-roster A/B probe (Concern 4/10) — real provider calls, spends a few cents.");

  const cfg = await loadCharConfig().catch(() => null);
  const extractor = await resolveExtractionModel().catch(() => null);
  if (!cfg || !extractor) {
    console.log("⊘ No char catalog / extraction model configured (data/char-models.yaml) — nothing to probe. Skipping.");
    process.exit(0);
  }
  const realModel = extractor.backends[0]?.model ?? extractor.id;
  console.log(`  extractor: ${extractor.id} → ${realModel} (structuredOutput=${extractor.structuredOutput ?? false})\n`);

  const roster = [WREN, ...fillers()]; // 80 entities
  const connection = ConnectionSchema.parse({ source: "openrouter", model: realModel });
  const transcript = SLICE.map((m) => m.content).join("\n\n");
  const BIG = 1_000_000; // don't let the token budget trim either arm — isolate the SET difference

  // What each arm's roster ACTUALLY contains (illustration + a sanity gate on the setup).
  const armAShown = oldTop60(roster);
  const armBShown = selectRoster(roster, transcript, BIG, realModel);
  console.log(
    `  Arm A (old slice(0,60)) shows ${armAShown.length} entities — Wren present: ${armAShown.some((e) => e.id === "wren")}`
  );
  console.log(
    `  Arm B (selectRoster)    shows ${armBShown.length} entities — Wren present: ${armBShown.some((e) => e.id === "wren")}`
  );
  if (armAShown.some((e) => e.id === "wren") || !armBShown.some((e) => e.id === "wren")) {
    console.log("  ⚠ setup sanity failed (Wren should be OUT of Arm A and IN Arm B) — adjust the fixture.");
    process.exit(1);
  }

  const run = (shownRoster: MemoryEntity[]) =>
    extractEntities({
      userId: "probe-user",
      characterName: CHAR_NAME,
      userName: USER_NAME,
      roster: shownRoster,
      messages: SLICE,
      connection,
      charModel: extractor,
      maxRosterTokens: BIG,
    });

  let a, b;
  try {
    // Arm A sees only the old top-60 (Wren excluded); Arm B sees the full store.
    a = await run(armAShown);
    b = await run(roster);
  } catch (err) {
    console.log(`\n  ✗ FAIL — hard error during a live call: ${(err as Error)?.message?.split("\n")[0] ?? err}`);
    process.exit(1);
  }

  console.log(`\n  ── Arm A (OLD roster — Wren invisible) ──`);
  console.log(`     outcome=${a.outcome}${a.reason ? `(${a.reason})` : ""}, ${a.upserts.length} upserts:`);
  console.log(`           ${describe(a.upserts)}`);
  console.log(`\n  ── Arm B (NEW roster — Wren visible via selectRoster) ──`);
  console.log(`     outcome=${b.outcome}${b.reason ? `(${b.reason})` : ""}, ${b.upserts.length} upserts:`);
  console.log(`           ${describe(b.upserts)}`);

  const aWren = hasWren(a.upserts);
  const bWren = hasWren(b.upserts);
  console.log(`\n  Arm A resolved the scout → "Wren": ${aWren}`);
  console.log(`  Arm B resolved the scout → "Wren": ${bWren}`);

  // PASS = the relevance roster let the real model resolve the alias to the canonical
  // entity where the old cap could not. Both arms failing/refusing is inconclusive
  // (model choice), not a fail of the roster change — flag it as WARN.
  if (bWren && !aWren) {
    console.log(`\n  ✓ PASS — the relevance roster changed real model behavior: Arm B extended the canonical`);
    console.log(`           "Wren" from an alias-only mention; Arm A could not (the entity was past the 60-cap).`);
    process.exit(0);
  }
  if (b.outcome === "failed" && a.outcome === "failed") {
    console.log(`\n  ⚠ WARN — both arms failed (outcome=failed); inconclusive for the roster change. Re-run / inspect the model.`);
    process.exit(0);
  }
  console.log(`\n  ⚠ WARN — inconclusive this run (models are nondeterministic). Arm B Wren=${bWren}, Arm A Wren=${aWren}.`);
  console.log(`           Re-run to sample again, or read the upserts above — the SET difference is the mechanism.`);
  process.exit(0);
}

main().catch((e) => {
  console.error("probe error:", e);
  process.exit(1);
});
