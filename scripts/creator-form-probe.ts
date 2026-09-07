// GATED LIVE-PROVIDER PROBE — does a non-human trait survive the PRODUCERS?
//
//   npm run probe:creator-form            # 8 concepts (default)
//   npm run probe:creator-form -- --n 16  # the real bar
//
// WHY THIS EXISTS, and why it is shaped like this.
//
// The trait bug shipped green because every existing check tested the wrong
// half. The chargen eval fixtures hand the expansion writers a blueprint with
// `visual.form` ALREADY SET — that measures the consumers, and is structurally
// incapable of measuring whether the blueprint ever emits it. The fake-seam
// suites run a fixture that (until 2026-09-07) had no `form` key at all. So the
// producing step — deal a concept, then build a blueprint from it — was the one
// thing never measured, and it was the thing that was broken: over 17 real
// builds `presence.body` carried the trait 14/17 while `visual.form` carried it
// 6/17, and only `form` reaches an image.
//
// This probe therefore runs the REAL producers end to end and asserts nothing
// about text it was handed:
//
//   creator_suggestion  → does the dealt concept keep the trait in its blurb?
//   creator_build_blueprint → does `presence.body` name the anatomy, and does
//                             `visual.form` carry the matching tag?
//
// It also reports the two failure modes that are invisible from a scoreboard:
// a `form` written as a SENTENCE ("futanari — has both a penis and a vulva")
// instead of the bare booru token, and a `no_object` miss split by whether the
// provider returned nothing or OUR schema rejected a body it did return.
//
// SPENDS REAL MONEY (one deal call + one blueprint call per sample, cents) and
// hits the live provider through the playground test credential. NOT part of
// `npm test`. Requires the dev DB and a configured managed catalog.

import "./evals/env.ts"; // FIRST — dotenv + the playground test key

const IDEA = "the futa step mother of {{user}}";
/** A `form` longer than this is a sentence, not a tag — booru is trained on the
 *  bare token and a phrase dilutes it. Three of the first six real values were
 *  definitions ("futa — has both cock and pussy"). */
const MAX_FORM_WORDS = 3;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const { pgPool } = await import("@/lib/auth/db");
  const { runPlaygroundTest } = await import("@/lib/prompts/playground");
  const { syncPrompts, getActivePrompt } = await import("@/lib/prompts/prompt-store");
  const { creatorBlueprintResultSchema, creatorSuggestionConceptSchema } = await import(
    "@/lib/characters/creator-schema"
  );
  const { conceptBlock } = await import("@/lib/characters/creator-build");
  const { detectBodyForm } = await import("@/lib/images/visual-identity");
  const { repairBlueprintForm } = await import("@/lib/characters/creator-build");
  const { ANGLES } = await import("@/lib/characters/creator-deal");

  await syncPrompts();
  const N = Math.max(1, Number(arg("--n") ?? 8) || 8);
  const deal = await getActivePrompt("creator_suggestion");
  const bp = await getActivePrompt("creator_build_blueprint");

  let conceptKept = 0;
  let bodyNamed = 0;
  let formSet = 0;
  let formShipped = 0;
  let formIsTag = 0;
  let dealMiss = 0;
  let bpEmpty = 0;
  let bpSchemaReject = 0;
  const badValues: string[] = [];

  for (let i = 0; i < N; i++) {
    // 1. DEAL a real concept. The angle rotates exactly as the dealer's does.
    const angle = ANGLES[i % ANGLES.length] ?? "";
    const d = await runPlaygroundTest({
      task: "creator_suggestion",
      template: deal.template,
      model: deal.model,
      variables: { idea: IDEA, angle, avoid: "" },
      adminUserId: "form-probe",
      skipRateLimit: true,
    });
    if (!d.ok || !d.result.output) {
      dealMiss++;
      continue;
    }
    const concept = creatorSuggestionConceptSchema.safeParse(JSON.parse(d.result.output));
    if (!concept.success) {
      dealMiss++;
      continue;
    }
    const pitch = `${concept.data.hook} ${concept.data.blurb} ${concept.data.tags.join(" ")}`;
    const keptInPitch = detectBodyForm(pitch) !== null;
    if (keptInPitch) conceptKept++;

    // 2. BUILD a blueprint from that concept — the producing step under test.
    const b = await runPlaygroundTest({
      task: "creator_build_blueprint",
      template: bp.template,
      model: bp.model,
      variables: { idea: IDEA, concept: conceptBlock({ ...concept.data, tags: concept.data.tags }) },
      adminUserId: "form-probe",
      skipRateLimit: true,
    });
    if (!b.ok || !b.result.output) {
      // The playground surfaces a miss as !ok; we cannot see textLen from here,
      // so count it as an outright miss and let the server log split the cause.
      bpEmpty++;
      console.log(`  #${i + 1} concept="${concept.data.name}" kept=${keptInPitch ? "Y" : "n"}  BLUEPRINT MISS`);
      continue;
    }
    const parsed = creatorBlueprintResultSchema.safeParse(JSON.parse(b.result.output));
    if (!parsed.success) {
      bpSchemaReject++;
      console.log(`  #${i + 1} concept="${concept.data.name}" kept=${keptInPitch ? "Y" : "n"}  SCHEMA REJECT`);
      continue;
    }
    const body = parsed.data.presence.body;
    const form = parsed.data.visual.form?.trim() ?? "";
    // What actually SHIPS: the persisted blueprint is the repaired one, so this
    // is the number that decides whether an image gets the tag. The raw model
    // rate above stays visible as the prompt-health signal.
    const shipped = repairBlueprintForm(parsed.data).visual.form?.trim() ?? "";
    if (shipped) formShipped++;
    const bodyHas = detectBodyForm(body) !== null;
    if (bodyHas) bodyNamed++;
    if (form) {
      formSet++;
      const words = form.split(/\s+/).length;
      if (words <= MAX_FORM_WORDS) formIsTag++;
      else badValues.push(form);
    }
    console.log(
      `  #${i + 1} concept="${concept.data.name}" kept=${keptInPitch ? "Y" : "n"} body=${bodyHas ? "Y" : "n"} form=${form ? JSON.stringify(form) : "MISSING"} shipped=${shipped ? JSON.stringify(shipped) : "NONE"}`,
    );
  }

  const denom = bodyNamed || 1;
  console.log(`\n── creator form probe (n=${N}, idea="${IDEA}") ──`);
  console.log(`  deal kept the trait in the pitch : ${conceptKept}/${N}`);
  console.log(`  blueprint named it in body       : ${bodyNamed}/${N}`);
  console.log(`  blueprint set visual.form (raw)  : ${formSet}/${bodyNamed}  ← prompt health only`);
  console.log(`  form AFTER repair (what ships)   : ${formShipped}/${bodyNamed}  ← the gate`);
  console.log(`  form is a BARE TAG (≤${MAX_FORM_WORDS} words)   : ${formIsTag}/${formSet || 1}`);
  if (badValues.length > 0) console.log(`  sentence-shaped values           : ${badValues.map((v) => JSON.stringify(v)).join(", ")}`);
  console.log(`  deal misses / bp misses / rejects: ${dealMiss} / ${bpEmpty} / ${bpSchemaReject}`);

  // The bar. `form` is what reaches an image; body-without-form is the bug.
  const formRate = formShipped / denom;
  const tagRate = formSet === 0 ? 1 : formIsTag / formSet;
  const ok = formRate >= 0.9 && tagRate >= 0.9;
  console.log(
    `\n  VERDICT: ${ok ? "PASS" : "FAIL"} (shipped form ${(formRate * 100).toFixed(0)}% ≥ 90%, bare-tag ${(tagRate * 100).toFixed(0)}% ≥ 90%)`,
  );
  console.log(`  NOTE: the raw rate is the model's; the shipped rate is what an image gets.`);
  await pgPool.end();
  if (!ok) process.exitCode = 1;
}

await main();
