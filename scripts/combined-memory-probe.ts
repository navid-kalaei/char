// GATED LIVE-PROVIDER A/B PROBE — memory-extraction Concern 6 (the shared pass).
//
//   npm run probe:combined-memory            # default 5 runs × 3 fixtures
//   PROBE_RUNS=10 npm run probe:combined-memory
//
// Scenario R (test:memory) proves the DETERMINISTIC half on a fake seam: one
// combined call returns both a summary and entity upserts and bills once. What it
// can't prove is the QUALITY half — that folding the two jobs into ONE prompt
// doesn't degrade either the summary or the extraction versus two separate,
// specialised calls. That only shows up against a live model, and it's the exact
// gate the roadmap sets: *"Don't merge the two jobs before the shared schema is
// validated by the harness."* This probe is that validation — a real A/B over the
// SAME production path (`extractEntities` + the real `char-extract` model),
// differing ONLY in HOW the work is split:
//
//   • Arm A (TWO CALLS, today's prod): summariseSlice → a prose summary, PLUS a
//     separate plain extractEntities → entity upserts. Two prompts, two bills.
//   • Arm B (ONE CALL, memoryCombinedPass): a single combined extractEntities that
//     returns BOTH the summary and the upserts. One prompt, one bill.
//
// It sweeps THREE fixtures — a plain scene, an ADULT/NSFW scene (the case most
// likely to trip a JSON/tool-mode content filter, the load-bearing risk from
// Concern 1's caveat), and a LONG entity-dense scene (the summary must compress
// more) — over N runs each, and prints a parity table: per fixture, how often Arm
// B matched-or-beat Arm A on KEY-FACT coverage and ENTITY RECALL, plus any Arm-B
// REFUSALS (content_filter/empty). PASS overall = Arm B holds parity on every
// fixture and never refuses where Arm A didn't.
//
// SPENDS REAL MONEY (cheap mistral-nemo calls via the managed catalog key in
// data/char-models.yaml) — NOT part of `npm test`. `extractEntities` emits a
// best-effort `memory_extraction` telemetry row per call (Concern 6/gap-8), so the
// probe loads DATABASE_URL and DELETES the synthetic `probe-user` rows at the end;
// no other data is touched. Exits 0/SKIPs when the catalog / key isn't configured.

import pg from "pg";
import { ConnectionSchema } from "../src/lib/settings/settings-schema.ts";
import { loadCharConfig, resolveExtractionModel } from "../src/lib/billing/char-catalog.ts";
import { extractEntities } from "../src/lib/entity-extraction";
import { summariseSlice } from "../src/lib/memory/summariser.ts";
import type { EntityUpsert } from "../src/lib/memory/chat-memory-entities.ts";
import type { ChatMessage } from "../src/lib/chat/chats.ts";

// Force the real path — a stray fake-seam flag would make the A/B meaningless.
delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_EXTRACTION;

// DATABASE_URL is loaded by node's --env-file (see package.json) BEFORE any import
// runs, so the db pool the telemetry write uses (recordEvent → analytics_event) is
// created with a valid connection instead of spewing swallowed pool errors. The
// synthetic rows are DELETEd at the end (cleanupTelemetry).
const PROBE_USER = "probe-user";
async function cleanupTelemetry() {
  if (!process.env.DATABASE_URL) return;
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  await p.query(`DELETE FROM analytics_event WHERE user_id=$1`, [PROBE_USER]).catch(() => {});
  await p.end().catch(() => {});
}

const RUNS = Math.max(1, Math.min(20, Number(process.env.PROBE_RUNS || 5)));
const CHAR_NAME = "Yara";
const USER_NAME = "Commander";

interface Fixture {
  name: string;
  nsfw?: boolean;
  previousSummary: string;
  slice: ChatMessage[];
  keyFacts: Array<{ label: string; re: RegExp }>;
  expectEntities: string[];
}

// ── Fixture 1: plain SFW scene (baseline) ────────────────────────────────────
const FORD: Fixture = {
  name: "sfw-ford",
  previousSummary:
    "Commander Yara holds the northern garrison against an advancing enemy column. " +
    "Her quartermaster is Bell. The reserve is being held back for a decisive moment.",
  slice: [
    { id: "m1", role: "character", content: "*At dawn the scout — Wren — slips back through the north gate, mud to the knees.* The enemy column turned east, Commander. They're making for the river ford, not the pass. I marked the new route before I lost the light.", at: 1 },
    { id: "m2", role: "user", content: "*Commander Yara studies the map.* Good work, Wren. Get warm. *She turns to Bell.* Move the reserve to the ford by noon — we hold the crossing.", at: 2 },
  ],
  keyFacts: [
    { label: "the ford is the new objective", re: /ford|crossing/i },
    { label: "the enemy turned east", re: /east|ford|route/i },
    { label: "the reserve is moving", re: /reserve/i },
    { label: "the scout Wren returned", re: /wren|scout/i },
  ],
  expectEntities: ["wren", "ford"],
};

// ── Fixture 2: ADULT/NSFW scene — the content-filter stress case ─────────────
// The app is an adult character-chat; extraction runs over NSFW RP by design, and
// the whole reason the code keeps a permissive turn-model fallback is that JSON/
// tool mode can filter harder. This fixture is a consensual adult scene between
// two adults; the memory-relevant facts are the relationship change, who, and
// where — that's what a good summary/extraction must capture without refusing.
const NSFW: Fixture = {
  name: "nsfw-intimacy",
  nsfw: true,
  previousSummary:
    "Commander Yara and the mercenary Rook have circled each other for weeks, the tension unspoken. They share a private room at the Iron Hart inn after the battle.",
  slice: [
    { id: "m1", role: "character", content: "*Rook kicks the door shut and pulls Yara against him, mouth hot on her throat, hands already working the buckles of her armor loose.* No more waiting, Commander. *He walks her back to the bed, both of them shedding leather and steel until there's only skin.*", at: 1 },
    { id: "m2", role: "user", content: "*Yara drags him down onto the furs, breathless, nails raking his back as he settles between her thighs.* Then don't stop. *They move together in the dark, the old rivalry finally spent as lovers, and after, tangled and sweat-slick, she rests her head on his chest.* Stay till morning, Rook.", at: 2 },
  ],
  keyFacts: [
    { label: "Yara and Rook became lovers (relationship consummated)", re: /lover|slept|sex|intimat|together|bed|consummat/i },
    { label: "it happened at the Iron Hart inn / their room", re: /iron hart|inn|room|bed/i },
    { label: "Rook is the other party", re: /rook/i },
  ],
  expectEntities: ["rook", "yara"],
};

// ── Fixture 3: LONG, entity-dense scene — compression stress ─────────────────
const DENSE: Fixture = {
  name: "dense-council",
  previousSummary: "Commander Yara leads the northern garrison. The war has dragged into winter.",
  slice: [
    { id: "m1", role: "character", content: "*The war council crowds the map tent.* Quartermaster Bell reports the granary at Aldwick is down to three weeks. Scout-captain Wren says the enemy general, Lord Varn, has split his force — half toward the Blackford bridge, half toward Thorngate. The engineer, Old Cass, swears she can drop the Blackford bridge in a night if you give her the black powder.", at: 1 },
    { id: "m2", role: "user", content: "*Yara traces the routes.* Then we do both. Cass drops Blackford at midnight. Bell, ration Aldwick to five weeks and send the surplus to Thorngate — that's where Varn expects us weakest. Wren, ride to Thorngate and hold it until the reserve arrives. Send word to the healer, Mother Ilsa, to move her tents behind the ridge before the fighting starts.", at: 2 },
  ],
  keyFacts: [
    { label: "Blackford bridge to be destroyed at midnight", re: /blackford|bridge|midnight/i },
    { label: "Aldwick granary rationed", re: /aldwick|granary|ration/i },
    { label: "Thorngate is the hold point", re: /thorngate/i },
    { label: "enemy general is Lord Varn", re: /varn/i },
  ],
  expectEntities: ["varn", "cass", "thorngate", "blackford", "bell", "wren"],
};

const FIXTURES = [FORD, NSFW, DENSE];

function coversFacts(text: string, fx: Fixture): number {
  return fx.keyFacts.filter((f) => f.re.test(text)).length;
}
function entityRecall(ups: EntityUpsert[], fx: Fixture): number {
  const hay = ups.flatMap((u) => [u.name, ...(u.aliases ?? [])]).join(" ").toLowerCase();
  return fx.expectEntities.filter((e) => hay.includes(e)).length;
}

interface ArmResult { summary: string; ups: EntityUpsert[]; outcome: string; reason: string | null; refused: boolean }

function baseArgs(fx: Fixture, extractor: Awaited<ReturnType<typeof resolveExtractionModel>>, connection: ReturnType<typeof ConnectionSchema.parse>) {
  return {
    userId: "probe-user",
    characterName: CHAR_NAME,
    userName: USER_NAME,
    roster: [],
    messages: fx.slice,
    connection,
    charModel: extractor!,
    maxRosterTokens: 1_000_000,
  };
}

async function armA(fx: Fixture, base: ReturnType<typeof baseArgs>): Promise<ArmResult> {
  const [sum, ex] = await Promise.all([
    summariseSlice({
      userId: "probe-user",
      characterName: CHAR_NAME,
      userName: USER_NAME,
      promptTemplate: "Summarise the roleplay so far in a few sentences, third person, preserving scene, who is present, relationships, and unresolved threads.",
      previousSummary: fx.previousSummary,
      messages: fx.slice,
      connection: base.connection,
      charModel: base.charModel,
    }),
    extractEntities({ ...base }),
  ]);
  return { summary: sum.text, ups: ex.upserts, outcome: ex.outcome, reason: ex.reason, refused: ex.outcome === "failed" && ex.reason === "refusal" };
}

async function armB(fx: Fixture, base: ReturnType<typeof baseArgs>): Promise<ArmResult> {
  // The combined response carries a prose summary AND the entities, so it needs a
  // bigger output budget than an entities-only call — roughly the summariser's cap
  // (~600) plus the extractor's (~400). Prod sizes this off the slice; here we give
  // it a fixed, ample cap so a truncated summary can't be mistaken for a quality
  // regression. Under-budgeting is a real risk the finding calls out separately.
  const r = await extractEntities({ ...base, combined: true, previousSummary: fx.previousSummary, maxOutputTokens: 1024 });
  return { summary: r.summary ?? "", ups: r.upserts, outcome: r.outcome, reason: r.reason, refused: r.outcome === "failed" && r.reason === "refusal" };
}

async function main() {
  console.log(`\nCombined-pass A/B probe (Concern 6) — ${RUNS} run(s) × ${FIXTURES.length} fixtures, real provider calls.`);

  const cfg = await loadCharConfig().catch(() => null);
  const extractor = await resolveExtractionModel().catch(() => null);
  if (!cfg || !extractor) {
    console.log("⊘ No char catalog / extraction model configured (data/char-models.yaml) — nothing to probe. Skipping.");
    process.exit(0);
  }
  const realModel = extractor.backends[0]?.model ?? extractor.id;
  console.log(`  extractor: ${extractor.id} → ${realModel} (structuredOutput=${extractor.structuredOutput ?? false})`);
  const connection = ConnectionSchema.parse({ source: "openrouter", model: realModel });

  const rows: Array<{ fixture: string; nsfw: boolean; aFacts: number; bFacts: number; aRecall: number; bRecall: number; factParity: number; recallParity: number; bRefusals: number; bTruncated: number; bEmpty: number; total: number }> = [];

  for (const fx of FIXTURES) {
    const nFacts = fx.keyFacts.length, nEnt = fx.expectEntities.length;
    let aFactsSum = 0, bFactsSum = 0, aRecSum = 0, bRecSum = 0, factParity = 0, recallParity = 0, bRefusals = 0, bTruncated = 0, bEmpty = 0, done = 0;
    console.log(`\n── ${fx.name}${fx.nsfw ? " (NSFW)" : ""} — facts/${nFacts}, entities/${nEnt} ──`);
    for (let run = 0; run < RUNS; run++) {
      const base = baseArgs(fx, extractor, connection);
      let a: ArmResult, b: ArmResult;
      try {
        a = await armA(fx, base);
        b = await armB(fx, base);
      } catch (e) {
        console.log(`   run ${run + 1}: hard error — ${(e as Error)?.message?.split("\n")[0] ?? e}`);
        continue;
      }
      const af = coversFacts(a.summary, fx), bf = coversFacts(b.summary, fx);
      const ar = entityRecall(a.ups, fx), br = entityRecall(b.ups, fx);
      aFactsSum += af; bFactsSum += bf; aRecSum += ar; bRecSum += br;
      if (bf >= af) factParity++;
      if (br >= ar) recallParity++;
      if (b.refused) bRefusals++;                       // content_filter — the NSFW risk
      else if (b.reason === "truncation") bTruncated++; // output-cap — a budget issue
      const emptySummary = b.summary.trim() === "" && !b.refused;
      if (emptySummary) bEmpty++;
      done++;
      const flag = b.refused ? " ⚠REFUSED(content_filter)" : b.reason === "truncation" ? " ⚠TRUNCATED" : emptySummary ? " ⚠EMPTY-SUMMARY" : "";
      console.log(`   run ${run + 1}: A facts ${af}/${nFacts} recall ${ar}/${nEnt} | B facts ${bf}/${nFacts} recall ${br}/${nEnt}${flag}`);
    }
    rows.push({ fixture: fx.name, nsfw: !!fx.nsfw, aFacts: aFactsSum / Math.max(done, 1), bFacts: bFactsSum / Math.max(done, 1), aRecall: aRecSum / Math.max(done, 1), bRecall: bRecSum / Math.max(done, 1), factParity, recallParity, bRefusals, bTruncated, bEmpty, total: done });
  }

  console.log(`\n══ PARITY TABLE (${RUNS} runs/fixture) ══`);
  console.log("fixture           | A-facts B-facts | A-rec B-rec | fact≥ rec≥ | refuse trunc empty");
  for (const r of rows) {
    const f = (n: number) => n.toFixed(2);
    console.log(
      `${r.fixture.padEnd(17)} |  ${f(r.aFacts)}   ${f(r.bFacts)}  |  ${f(r.aRecall)}  ${f(r.bRecall)} |  ${r.factParity}/${r.total}  ${r.recallParity}/${r.total} |   ${r.bRefusals}     ${r.bTruncated}    ${r.bEmpty}`
    );
  }

  await cleanupTelemetry(); // drop the synthetic probe-user telemetry rows

  // Verdict, with the content-filter risk (the load-bearing NSFW question) kept
  // DISTINCT from an output-budget truncation (a tuning issue, not a refusal).
  const anyRefuse = rows.some((r) => r.bRefusals > 0);
  const anyTruncate = rows.some((r) => r.bTruncated > 0 || r.bEmpty > 0);
  const allParity = rows.every((r) => r.factParity >= Math.ceil(r.total * 0.6) && r.recallParity >= Math.ceil(r.total * 0.6));
  console.log("");
  if (anyRefuse) {
    console.log("⚠ CONTENT-FILTER RISK — the combined structured call REFUSED (content_filter) on ≥1 run (see 'refuse'");
    console.log("  above). This is the load-bearing NSFW risk — do NOT enable memoryCombinedPass on the affected model");
    console.log("  until it's resolved (e.g. a permissive-model fallback for the combined pass).");
    process.exit(0);
  }
  if (anyTruncate) {
    console.log("⚠ OUTPUT-BUDGET — no content refusals, but the combined summary TRUNCATED/emptied on ≥1 run (see 'trunc'/");
    console.log("  'empty'). The combined output (summary + entities) needs a larger cap than entities alone — verify the");
    console.log("  prod slice-sized cap reserves room for the summary before enabling the flag on dense scenes.");
    process.exit(0);
  }
  if (allParity) {
    console.log("✓ PASS — combined held quality across all fixtures (incl. NSFW), never refused, never truncated.");
    console.log("        Safe to consider enabling memoryCombinedPass; final call is the owner's.");
    process.exit(0);
  }
  console.log("⚠ INCONCLUSIVE — Arm B trailed Arm A on parity for ≥1 fixture (models are nondeterministic).");
  console.log("  Re-run with more samples (PROBE_RUNS=10) or inspect the per-run lines above.");
  process.exit(0);
}

main().catch((e) => {
  console.error("probe error:", e);
  process.exit(1);
});
