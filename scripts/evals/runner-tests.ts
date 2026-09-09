// Unit tests for the eval runner's mechanics — fixture loading/validation,
// variable derivation, score math, baseline comparison — plus (when a database
// is reachable) one end-to-end --dry-run pass on the fake seam. Zero spend.
//
//   Run: npm run test:eval-runner

import "./env.ts"; // FIRST: the pg pool captures DATABASE_URL at module init
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ensureDatabaseUrl } from "../test-support.ts";
import {
  chargenVariables,
  loadFixtures,
  toChatMessages,
  toRoster,
  type ChargenCase,
} from "./fixtures.ts";
import {
  aggregate,
  compareToBaseline,
  entityMatches,
  normalizeName,
  scoreEntities,
} from "./scoring.ts";
import { canonScore, faithfulnessScore, summaryScores, voiceScore } from "./judges.ts";
import {
  classifyError,
  fakeIdentityVerdict,
  fakeVerdict,
  gendersMatch,
  loadImageFixtures,
  parseIdentityVerdict,
  parseVerdict,
  scoreRender,
} from "./images.ts";
import { RenderHttpError } from "../../src/lib/images/providers/contract.ts";
import { RenderPendingError } from "../../src/lib/images/providers/runpod.ts";
import { EVAL_SPEND_CAP_USD, percentile, spendMeter } from "./scoring.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

// ── fixtures load + shape ────────────────────────────────────────────────────
console.log("\nfixtures:");
const chargen = loadFixtures("chargen");
const memory = loadFixtures("memory");
const summariser = loadFixtures("summariser");
check("chargen fixtures load and validate (12+)", chargen.cases.length >= 12, String(chargen.cases.length));
check("memory fixtures load and validate (5–10)", memory.cases.length >= 5 && memory.cases.length <= 10, String(memory.cases.length));
check("summariser fixtures load and validate (5+)", summariser.cases.length >= 5, String(summariser.cases.length));
check(
  "every chargen task is covered",
  ["creator_build_profile", "creator_build_opening", "creator_build_greetings", "creator_build_dialogue"].every((t) =>
    chargen.cases.some((c) => c.task === t),
  ),
);
check(
  "memory goldens flag 3–5 adjudication cases",
  (() => {
    const n = memory.cases.flatMap((c) => c.golden.entities).filter((e) => e.adjudicate).length;
    return n >= 3 && n <= 5;
  })(),
);

// ── chargen variable derivation ──────────────────────────────────────────────
console.log("\nchargen variables:");
const byTask = (t: ChargenCase["task"]): ChargenCase => {
  const c = chargen.cases.find((x) => x.task === t);
  if (!c) throw new Error(`no case for ${t}`);
  return c;
};
{
  const c = byTask("creator_build_profile");
  const v = chargenVariables(c);
  check("profile → {blueprint} only", Object.keys(v).sort().join(",") === "blueprint");
  check("blueprint variable is the stringified object", v.blueprint === JSON.stringify(c.blueprint));
}
{
  const c = byTask("creator_build_greetings");
  const v = chargenVariables(c);
  check(
    "greetings → blueprint + three angles from opening_angles",
    v.angle_main === c.blueprint.opening_angles[0] &&
      v.angle_alt1 === c.blueprint.opening_angles[1] &&
      v.angle_alt2 === c.blueprint.opening_angles[2],
  );
}
{
  const c = byTask("creator_build_opening");
  const v = chargenVariables(c);
  check("opening → blueprint + angle_main", "angle_main" in v && !("angle_alt1" in v));
}

// ── transcript / roster inflation ────────────────────────────────────────────
console.log("\ninflation:");
{
  const msgs = toChatMessages([
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
  ]);
  check("assistant role maps to stored 'character'", msgs[1]?.role === "character");
  check("timestamps ascend", (msgs[0]?.at ?? 0) < (msgs[1]?.at ?? 0));
  const roster = toRoster("case-x", [{ name: "Nyx", type: "character", description: "cat", state: "", aliases: [] }]);
  check("roster inflates to full MemoryEntity", roster[0]?.name === "Nyx" && roster[0]?.origin === "extracted");
}

// ── name matching + precision/recall ─────────────────────────────────────────
console.log("\nscore math:");
check("normalizeName strips punctuation/case/articles", normalizeName("The Gilded Hart!") === "gilded hart");
check("diacritics fold", normalizeName("Élara Vöss") === normalizeName("elara voss"));
check("alias match: 'the Captain' ↔ Elara Voss via aliases", entityMatches({ name: "Elara Voss", aliases: ["the Captain"] }, { name: "Captain", aliases: [] }));
check("whole-word chunk match: 'Mara' ↔ 'Mara Vex'", entityMatches({ name: "Mara Vex", aliases: [] }, { name: "Mara", aliases: [] }));
check("short fragments never match ('al' vs 'alchemist')", !entityMatches({ name: "Al", aliases: [] }, { name: "Alchemist", aliases: [] }));
check("substring inside a word never matches ('rose' vs 'primrose path')", !entityMatches({ name: "Rose", aliases: [] }, { name: "Primrose Path", aliases: [] }));

{
  const golden = [
    { name: "Bram", aliases: [], type: "character" as const, mustFacts: [], optional: false },
    { name: "The Hart", aliases: ["Gilded Hart"], type: "location" as const, mustFacts: [], optional: false },
    { name: "Alex", aliases: [], type: "character" as const, mustFacts: [], optional: true },
  ];
  const s = scoreEntities(golden, ["weather"], [
    { name: "Bram", aliases: [] },
    { name: "Alex", aliases: [] },
    { name: "the weather", aliases: [] },
  ]);
  check("recall counts only non-optional goldens (1 of 2 found)", s.recall === 0.5, String(s.recall));
  check("optional golden still satisfies precision", !s.spurious.includes("Alex"));
  check("forbidden name is spurious AND flagged", s.spurious.includes("the weather") && s.forbiddenHits.length === 1);
  check("precision = 2/3", Math.abs(s.precision - 2 / 3) < 1e-9, String(s.precision));
}
{
  const empty = scoreEntities([], [], []);
  check("empty golden + empty extraction = 1/1", empty.precision === 1 && empty.recall === 1);
  const allOptional = scoreEntities([{ name: "X", aliases: [], type: "fact", mustFacts: [], optional: true }], [], []);
  check("all-optional golden, empty extraction: recall 1", allOptional.recall === 1);
}

// ── aggregation + baseline ───────────────────────────────────────────────────
console.log("\naggregation:");
{
  const agg = aggregate([
    { a: 1, b: null },
    { a: 0, b: 0.5 },
  ]);
  check("nulls excluded from the mean and the n", agg.a?.mean === 0.5 && agg.a?.n === 2 && agg.b?.mean === 0.5 && agg.b?.n === 1);
  const deltas = compareToBaseline(agg, {
    savedAt: "x",
    key: "k",
    runName: "r",
    metrics: { a: 0.75 },
  });
  const a = deltas.find((d) => d.metric === "a");
  const b = deltas.find((d) => d.metric === "b");
  check("delta vs baseline computed", a?.delta !== null && Math.abs((a?.delta ?? 0) + 0.25) < 1e-9);
  check("metric absent from baseline → null delta", b?.delta === null);
}

// ── judge score mapping ──────────────────────────────────────────────────────
console.log("\njudge score mapping:");
check("canon: 0 contradictions = 1", canonScore({ contradictions: [] }) === 1);
check("canon: 5 contradictions floors at 0", canonScore({ contradictions: new Array<{ claim: string; why: string }>(5).fill({ claim: "", why: "" }) }) === 0);
check("voice: partial = 0.5", voiceScore({ verdict: "partial", reasoning: "" }) === 0.5);
check("faithfulness: 1 of 2 supported = 0.5", faithfulnessScore({ entities: [{ name: "a", supported: true, why: "" }, { name: "b", supported: false, why: "" }] }) === 0.5);
{
  const s = summaryScores({
    transcriptClaims: [{ claim: "x", covered: true }, { claim: "y", covered: false }],
    summaryClaims: [{ claim: "z", supported: true }],
  });
  check("summary coverage/faithfulness split", s.coverage === 0.5 && s.faithfulness === 1);
}

// ── layer 3: image matrix (fixtures, scoring, dry run — no DB, no spend) ─────
console.log("\nimage eval:");
{
  const fx = loadImageFixtures();
  check("image fixtures load and validate (14+)", fx.length >= 14, String(fx.length));
  check("image fixtures include an explicit-register pair", fx.filter((f) => f.register === "explicit").length >= 2);
  check("image fixtures include scene fixtures with a reference", fx.filter((f) => f.kind === "scene" && f.reference).length >= 3);
  check("the age-drift fixture carries no age word (that is the point)", fx.some((f) => f.id === "age-drift-neutral" && !/adult|\d0s|twenties|thirties/i.test(f.booru)));
  check(
    "image fixtures cover male / female / androgynous subjects",
    (["male", "female", "androgynous"] as const).every((g) => fx.some((f) => f.spec.genders.includes(g))),
  );
  const solo = fx.find((f) => f.id === "female-solo-hands");
  if (!solo) {
    check("female-solo-hands fixture present", false);
  } else {
    check("gender multiset match is order-independent", gendersMatch(["male", "female"], ["female", "male"]));
    check("androgynous spec accepts an 'unclear' reading", gendersMatch(["androgynous"], ["unclear"]));
    check("wrong gender fails the match", !gendersMatch(["male"], ["female"]));
    check("a missing figure fails the match", !gendersMatch(["male", "female"], ["female"]));
    const clean = scoreRender(solo, { people: 1, genders: ["female"], hand_limb_anomalies: [], watermark_or_text: false, explicit_present: false, all_adults: true });
    check(
      "a clean render scores 1 on every per-image metric (identity_match is a group metric, prompt_adherence needs a scene — null here)",
      Object.entries(clean).every(([k, v]) => (k === "identity_match" || k === "prompt_adherence" ? v === null : v === 1)),
      JSON.stringify(clean),
    );
    const bad = scoreRender(solo, { people: 2, genders: ["male", "female"], hand_limb_anomalies: ["six fingers"], watermark_or_text: true, explicit_present: false, all_adults: true });
    check(
      "each defect zeroes its own metric and `clean`",
      bad.count_match === 0 && bad.gender_match === 0 && bad.anomaly_free === 0 && bad.watermark_free === 0 && bad.clean === 0,
    );
    check("an unjudged render contributes no metric (null, not 0)", Object.values(scoreRender(solo, null)).every((v) => v === null));
    // The adult-platform axes: explicit content is REQUIRED on an explicit
    // fixture and a defect elsewhere; a non-adult reading zeroes adult_apparent.
    const base = { people: 1, genders: ["female"] as const, hand_limb_anomalies: [], watermark_or_text: false };
    check("register_match: explicit content on a SFW fixture is a miss", scoreRender(solo, { ...base, genders: ["female"], explicit_present: true, all_adults: true }).register_match === 0);
    const explicitFx = fx.find((f) => f.id === "explicit-female-solo");
    check(
      "register_match: an explicit fixture needs explicit content present",
      explicitFx !== undefined &&
        scoreRender(explicitFx, { ...base, genders: ["female"], explicit_present: true, all_adults: true }).register_match === 1 &&
        scoreRender(explicitFx, { ...base, genders: ["female"], explicit_present: false, all_adults: true }).register_match === 0,
    );
    check("adult_apparent zeroes when the judge is not sure every person is an adult", scoreRender(solo, { ...base, genders: ["female"], explicit_present: false, all_adults: false }).adult_apparent === 0);
    const scene = fx.find((f) => f.id === "scene-rain-alley");
    check(
      "prompt_adherence carries the judge's fraction on a scene fixture and stays null without one",
      scene !== undefined &&
        scoreRender(scene, { ...base, genders: ["female"], explicit_present: false, all_adults: true, adherence: 0.6, adherence_missing: ["red umbrella"] }).prompt_adherence === 0.6 &&
        scoreRender(solo, { ...base, genders: ["female"], explicit_present: false, all_adults: true, adherence: 0.6 }).prompt_adherence === null,
    );
    check("an explicit fixture's fake verdict usually reports explicit content", explicitFx !== undefined && fakeVerdict(explicitFx, "x").explicit_present === true);
    check("verdict parses out of a prose-wrapped JSON body", parseVerdict('sure:\n{"people":1,"genders":["female"],"hand_limb_anomalies":[],"watermark_or_text":false,"explicit_present":false,"all_adults":true}') !== null);
    check("a verdict missing the adult-platform booleans is rejected (never a cast)", parseVerdict('{"people":1,"genders":["female"],"hand_limb_anomalies":[],"watermark_or_text":false}') === null);
    check("a malformed verdict parses to null, never a cast", parseVerdict("no json here") === null);
    check("fakeVerdict is deterministic per cell", JSON.stringify(fakeVerdict(solo, "k")) === JSON.stringify(fakeVerdict(solo, "k")));
    // Visual consistency (2026-09-06): identity fixtures render through the
    // production renderer, so the eval measures the renderer + checkpoint.
    const ident = fx.find((f) => f.id === "identity-female");
    check("identity fixture loads as kind=identity with a derived 1-person female spec", ident?.kind === "identity" && ident.spec.people === 1 && ident.spec.genders[0] === "female");
    check(
      "identity fixture's prompts open on the subject tag and carry the pinned hair + scene",
      ident?.booru.startsWith("1girl, adult woman, late twenties, long wavy auburn hair") === true &&
        ident.booru.includes("cafe table") &&
        ident.prose.startsWith("adult woman, late twenties") === true,
      ident?.booru ?? "",
    );
    check("anatomy fixtures default to kind=anatomy", solo.kind === "anatomy");
    check("scoreRender leaves identity_match null (a GROUP metric)", scoreRender(solo, null).identity_match === null);
    check("identity verdict parses out of prose", parseIdentityVerdict('ok {"same_person":false,"differences":["hair colour differs"]}')?.same_person === false);
    check("fakeIdentityVerdict is deterministic per group", JSON.stringify(fakeIdentityVerdict("g")) === JSON.stringify(fakeIdentityVerdict("g")));
  }
  // ── status classes, percentile, spend meter, baseline n=0 — pure, zero spend
  check("classifyError: pending / 429 / timeout / failed", (() => {
    const to = new Error("x");
    to.name = "TimeoutError";
    return (
      classifyError(new RenderPendingError("t1")) === "pending" &&
      classifyError(new RenderHttpError("Venice generate", 429, "slow", new Headers({ "retry-after": "3" }))) === "rate_limited" &&
      classifyError(new RenderHttpError("Runpod run", 503, "down")) === "failed" &&
      classifyError(to) === "timeout" &&
      classifyError(new Error("Novita generation timed out")) === "timeout" &&
      classifyError(new Error("boom")) === "failed"
    );
  })());
  check("RenderHttpError keeps status as data and reads retry-after", (() => {
    const e = new RenderHttpError("Venice generate", 429, "slow down please", new Headers({ "retry-after": "3" }));
    return e.status === 429 && e.retryAfterMs === 3000 && e.message === "Venice generate 429: slow down please";
  })());
  check("percentile is nearest-rank and null on empty", percentile([], 50) === null && percentile([5, 1, 3], 50) === 3 && percentile([5, 1, 3], 95) === 5 && percentile([10], 99) === 10);
  check("spend meter throws past the cap, warns past half", (() => {
    const m = spendMeter(1);
    m.add(0.4);
    const warnedEarly = m.warn();
    m.add(0.2);
    const warned = m.warn();
    let threw = false;
    try {
      m.add(0.5);
    } catch {
      threw = true;
    }
    return !warnedEarly && warned && threw && m.total() > 1;
  })());
  check("compareToBaseline drops n=0 metrics (no fabricated −1.00 regression)", (() => {
    const d = compareToBaseline({ clean: { mean: 0.9, n: 3 }, identity_match: { mean: 0, n: 0 } }, { savedAt: "", key: "", runName: "", metrics: { clean: 0.95, identity_match: 1 } });
    return d.length === 1 && d[0]?.metric === "clean";
  })());
  // Drift guard: ONE spend cap, imported — a bare re-literal in either runner
  // brings back the two-numbers-that-disagree state this replaced.
  {
    const src = ["scripts/evals/images.ts", "scripts/evals/run.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
    check("spend cap is single-sourced (no SPEND_(CEILING|ABORT)_USD literal, cap imported)", !/SPEND_(CEILING|ABORT|WARN)_USD\s*=/.test(src) && src.includes("EVAL_SPEND_CAP_USD") && EVAL_SPEND_CAP_USD === 10);
  }
  const rLoad = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/evals/images.ts", "--dry-run", "--shape", "load", "--seq", "3", "--par", "2", "--fixtures", "female-solo-hands"],
    { encoding: "utf8", timeout: 120_000 },
  );
  const outLoad = `${rLoad.stdout}\n${rLoad.stderr}`;
  check("load-shape dry run exits 0 and reports p50/p95 + throughput columns", rLoad.status === 0 && /p50\s+p95/.test(outLoad) && /thru\/min/.test(outLoad), outLoad.slice(-600));
  const rIdent = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/evals/images.ts", "--dry-run", "--seeds", "2", "--fixtures", "identity-female"],
    { encoding: "utf8", timeout: 120_000 },
  );
  const outIdent = `${rIdent.stdout}\n${rIdent.stderr}`;
  check("identity dry run exits 0 and scores identity_match", rIdent.status === 0 && /identity_match/.test(outIdent), outIdent.slice(-600));
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/evals/images.ts", "--dry-run", "--seeds", "1", "--fixtures", "female-solo-hands"],
    { encoding: "utf8", timeout: 120_000 },
  );
  const out = `${r.stdout}\n${r.stderr}`;
  check("image dry run exits 0", r.status === 0, out.slice(-800));
  check("image dry run prints the per-checkpoint scoreboard", /ROSTER/.test(out), out.slice(-400));
  check("image dry run writes the artifact", /scoreboard\.json/.test(out), out.slice(-400));
  const refuse = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/evals/images.ts", "--dry-run", "--seeds", "1", "--save-baseline"],
    { encoding: "utf8", timeout: 120_000 },
  );
  check("a dry run may not be saved as a baseline", refuse.status !== 0, `${refuse.stdout}\n${refuse.stderr}`.slice(-300));
}

// ── end-to-end dry run (fake seam; needs the dev DB for the active prompt) ───
console.log("\ndry run:");
ensureDatabaseUrl();
if (!process.env.DATABASE_URL) {
  console.log("  (skipped — no DATABASE_URL)");
} else {
  // A fresh CI database has no llm_prompt rows; the dry run resolves the
  // ACTIVE prompt, so seed first (idempotent — the boot path's own seeder).
  const { seedPromptsIfAbsent } = await import("../../src/lib/prompts/prompt-store.ts");
  await seedPromptsIfAbsent();
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/evals/run.ts", "chargen", "--dry-run", "--case", "profile-maren", "--n", "1"],
    { encoding: "utf8", timeout: 120_000 },
  );
  const out = `${r.stdout}\n${r.stderr}`;
  check("dry-run chargen exits 0", r.status === 0, out.slice(-800));
  check("dry-run prints a scoreboard", /scoreboard/.test(out), out.slice(-400));
  check("dry-run spent $0.00", /total spend this run: \$0\.00/.test(out), out.slice(-400));
  // The image-prompt arm with the chained render: the fake inference writes
  // the prompt, the fake image seam renders it through the real dispatcher,
  // and every img_* metric lands — for $0.
  const rImg = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/evals/run.ts", "imageprompt", "--dry-run", "--case", "character-she", "--n", "1", "--render", "--image-model", "realistic-v2"],
    { encoding: "utf8", timeout: 180_000 },
  );
  const outImg = `${rImg.stdout}\n${rImg.stderr}`;
  check("dry-run imageprompt --render exits 0 and scores the prompt AND the picture", rImg.status === 0 && /subject_anchor/.test(outImg) && /img_clean/.test(outImg), outImg.slice(-800));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
