// GATED LIVE-PROVIDER PROBE — image subject anchoring (audit I1 + I3).
//
//   npm run probe:image-subject
//
// The fix for symptom #3 ("a female character came back rendered male") is two
// halves that the fake seams cannot prove:
//
//   I1 — `IMAGE_PROMPT_CONTENT_RULES` now orders the model to OPEN the prompt on
//        the subject (count + gender + adult age for booru; an explicit
//        "<gender> …" opening for prose). Only a real model shows whether it
//        obeys, so this probe runs `image_prompt_from_character` on a she/her and
//        a he/him card in BOTH formats and grades the opening.
//   I3 — `portraitPrompt` derives that tag deterministically from the blueprint
//        pronouns. Deterministic code needs no model, but the RENDER does: this
//        probe sends one real portrait through `generateImage` and reports the
//        exact positive prompt the provider was handed.
//
// SPENDS REAL MONEY (five text derivations + one image render — cents, metered
// to a temp user funded by an admin credit, no card involved) and hits the live
// providers; NOT part of `npm test`. Requires the dev DB, a configured managed
// model catalog and a configured image catalog.
//
// Contract failures (no subject tag at all) are FAIL; wording judgment (which
// exact synonym the model chose) is WARN — that tunes in /admin/prompts.
//
// `--no-render` runs the I1 half only (no image spend, no image provider). Novita
// is the ONLY image backend in the catalog, so during a Novita outage that flag is
// the difference between "the probe is red" and "the probe could not be run".

import { randomUUID } from "node:crypto";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdSql } from "./lib/test-ids.mjs";
import pg from "pg";

// The REAL providers are the point: kill the fake seams before any import reads them.
delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_IMAGE;

const { pgPool } = await import("../src/lib/auth/db.ts");
// short_id went NOT NULL after these probes were written — mint one the way the app does.
const { newPublicId } = await import("../src/lib/short-id.ts");
const { credit } = await import("../src/lib/billing/wallet.ts");
const { runTask } = await import("../src/lib/prompts/task-executor.ts");
const { syncPrompts } = await import("../src/lib/prompts/prompt-store.ts");
const { pickStudioModel } = await import("../src/lib/studio/models.ts");
const { generateImage } = await import("../src/lib/images/generate.ts");
const { portraitPrompt } = await import("../src/lib/characters/creator-build.ts");
const { booruSubjectTag } = await import("./evals/validators.ts");
const { AppSettingsSchema } = await import("../src/lib/settings/settings-schema.ts");
const { MANAGED_SOURCE } = await import("../src/lib/connection/providers.ts");

/** Skip the paid render half — see the header note on the single image backend. */
const NO_RENDER = process.argv.includes("--no-render");

const RUN = Date.now();
const EMAIL = `subject-probe-${RUN}@local.dev`;
const USER_ID = `subject-probe-${RUN}`;

let pass = 0;
let fail = 0;
let warn = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
function soft(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    warn++;
    console.log(
      `  \x1b[33m⚠ ${name}\x1b[0m${detail ? ` — ${detail}` : " (template judgment — tune in /admin/prompts)"}`,
    );
  }
}

/** Two cards whose gender is unmistakable in the description AND in the tags,
 *  so a missing subject tag is the PROMPT's failure, not a guessing game. */
const CARDS = {
  female: {
    name: "Mirelle",
    description:
      "Mirelle is a woman in her early thirties, a tall alchemist with copper hair and sharp green eyes, usually elbow-deep in a cluttered lab of glowing vials and half-dismantled clockwork. She wears a scorched leather apron over a linen shirt.",
    personality: "Dry, exacting, allergic to small talk.",
    tags: "alchemist, she/her, adult woman, steampunk",
  },
  male: {
    name: "Tobias",
    description:
      "Tobias is a man in his forties, a broad-shouldered harbour pilot with a greying beard and weather-cracked hands, usually in an oilskin coat on a rain-lashed quay. A brass whistle hangs at his throat.",
    personality: "Blunt, patient, superstitious about the tide.",
    tags: "harbour-pilot, he/him, adult man, maritime",
  },
} as const;

async function derive(
  card: (typeof CARDS)[keyof typeof CARDS],
  format: "booru" | "prose",
  hintTag: string,
): Promise<{ ok: true; model: string; out: string } | { ok: false; detail: string }> {
  const settings = AppSettingsSchema.parse({});
  settings.connection.source = MANAGED_SOURCE; // entitlement: managed tier
  const res = await runTask({
    userId: USER_ID,
    task: "image_prompt_from_character",
    variables: { ...card, prompt_format: format, hint_tag: hintTag },
    groupId: randomUUID(),
    attempt: 1,
    settings,
  });
  return res.ok
    ? { ok: true, model: res.model, out: res.output.trim() }
    : { ok: false, detail: `${res.code}: ${res.message.slice(0, 200)}` };
}

/** Word-level gender read of a prose opening — the first ~8 words only, because
 *  "opens on the subject" is exactly a claim about the opening. */
function proseGender(out: string): "female" | "male" | "none" {
  const head = out.split(/\s+/).slice(0, 8).join(" ").toLowerCase();
  if (/\b(woman|female|lady|she|her)\b/.test(head)) return "female";
  if (/\b(man|male|he|his|him)\b/.test(head)) return "male";
  return "none";
}

async function main(): Promise<void> {
  const sync = await syncPrompts();
  console.log(
    `\n  prompt sync: seeded=${sync.seeded.length} synced=${sync.synced.length} held=${sync.held.length}`,
  );
  // A HELD image_prompt_from_character means an admin edit is live and the new
  // rules are sitting in an inactive draft — the probe would grade the OLD text.
  check(
    "the new image-prompt rules are the ACTIVE prompt (no admin HOLD)",
    !sync.held.some((h) => h.task === "image_prompt_from_character"),
    "an admin-authored version is active; activate the new draft in /admin/prompts first",
  );

  await pgPool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", birthdate, gender, handle, short_id, "createdAt", "updatedAt")
     VALUES ($1, 'Probe', $2, true, '1995-06-15', 'female', $3, $4, now(), now())`,
    [USER_ID, EMAIL, `ip${RUN.toString(36)}`, newPublicId()],
  );
  await credit({
    userId: USER_ID,
    amountMicro: 500_000,
    source: "admin",
    refId: `subject-probe-${RUN}`,
  });

  console.log("\n=== I1 · image_prompt_from_character — booru format ===");
  for (const [label, card] of Object.entries(CARDS)) {
    const r = await derive(card, "booru", "photorealistic");
    if (!r.ok) {
      check(`${label}: derivation ran`, false, r.detail);
      continue;
    }
    console.log(`\n  ${label} (${card.name}, ${r.model}):\n    ${r.out.slice(0, 220)}`);
    const tag = booruSubjectTag(r.out);
    check(`${label}: opens on a booru subject tag`, tag !== null, `got "${r.out.slice(0, 60)}…"`);
    const head = r.out.slice(0, 80).toLowerCase();
    soft(
      `${label}: the subject tag carries the right gender`,
      label === "female" ? /1girl|1woman/.test(head) : /1boy|1man/.test(head),
      `opening was "${r.out.slice(0, 60)}"`,
    );
    soft(`${label}: an adult-age token rides with it`, /adult|mature/.test(head), `"${head}"`);
  }

  console.log("\n=== I1 · image_prompt_from_character — prose format ===");
  for (const [label, card] of Object.entries(CARDS)) {
    const r = await derive(card, "prose", "cinematic");
    if (!r.ok) {
      check(`${label}: derivation ran`, false, r.detail);
      continue;
    }
    console.log(`\n  ${label} (${card.name}):\n    ${r.out.slice(0, 220)}`);
    soft(
      `${label}: the prose opening names the gender`,
      proseGender(r.out) === label,
      `read as "${proseGender(r.out)}" from "${r.out.split(/\s+/).slice(0, 8).join(" ")}"`,
    );
  }

  console.log("\n=== I3 · creator first portrait ===");
  const settings = AppSettingsSchema.parse({});
  const model = await pickStudioModel(settings.studioQuality, null);
  if (!model) {
    check("an image model is available for the standard tier", false, "empty image catalog");
  } else {
    // Exactly what runFirstPortrait builds: the landed look line + the pronouns
    // the blueprint pinned. he/him is the interesting case — it is the direction
    // the checkpoint bias does NOT already favour.
    const prompt = portraitPrompt(
      "Tobias",
      "adult man, greying beard, oilskin coat, lantern light, grey sea behind",
      "he/him",
      model.promptFormat,
    );
    // The count tag is booru vocabulary only — on the standard tier's PROSE
    // checkpoint the subject is the gender+age half alone.
    const expected = model.promptFormat === "booru" ? "1boy, adult man, " : "adult man, ";
    console.log(`\n  our prompt:  ${prompt}`);
    console.log(`  model:       ${model.id} (${model.promptFormat}, ${model.backend.checkpoint})`);
    console.log(`  qualityPrefix: ${model.qualityPrefix ?? "(none)"}`);
    check(
      "portraitPrompt opens on the pronoun-derived subject tag",
      prompt.startsWith(expected),
      prompt.slice(0, 60),
    );
    check("…and carries no hardcoded style tag", !prompt.includes("painterly"), prompt);

    if (NO_RENDER) {
      console.log("  (--no-render: the deterministic prompt is graded above; no image spend)");
      return;
    }
    // generateImage needs a real subject to hang the provenance row off — the
    // build's own render is character-scoped, so mirror that.
    const cardId = `imgsubj${RUN}`;
    const lineageId = `subject-probe-${RUN}-lin`;
    const now = Date.now();
    await pgPool.query(
      `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1,$2,NULL,$3)`,
      [cardId, JSON.stringify({ name: "Tobias", spec: "chara_card_v3", description: CARDS.male.description }), now],
    );
    await pgPool.query(
      `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
       VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4)`,
      [lineageId, USER_ID, cardId, now],
    );
    await pgPool.query(
      `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1,$2,1,$3)`,
      [lineageId, cardId, now],
    );

    const res = await generateImage(USER_ID, {
      modelId: model.id,
      characterLineageId: lineageId,
      sessionId: `probe:${RUN}`,
      flowName: "image_subject_probe",
      prompt,
      orientation: "portrait",
      platformPaid: true,
    });
    check("the render succeeded", res.ok, res.ok ? "" : `${res.code}: ${res.message}`);
    if (res.ok) {
      const row = await pgPool.query<{ prompt: string }>(
        `SELECT prompt FROM generated_image WHERE ref = $1`,
        [res.ref],
      );
      const stored = row.rows[0]?.prompt ?? "";
      // generate.ts:306 — the provider's positive is qualityPrefix + our prompt.
      console.log(
        `\n  provider positive: ${[model.qualityPrefix, stored].filter(Boolean).join(", ")}`,
      );
      check(
        "the recorded render prompt starts with the derived subject tag",
        stored.startsWith(expected),
        stored.slice(0, 80),
      );
      // Found while writing this probe: several catalog rows put "mature female"
      // in qualityPrefix, which lands AHEAD of the subject tag in the request and
      // pushes the render female no matter whose portrait it is (audit I1's whole
      // point). Reported, never auto-fixed — the catalog is an encrypted,
      // deploy-shipped file and that tag is also an 18+ guard.
      soft(
        "the model's qualityPrefix does not contradict the subject",
        !/\b(female|male|girl|boy|woman|man)\b/i.test(model.qualityPrefix ?? ""),
        `qualityPrefix pins a gender: "${model.qualityPrefix ?? ""}"`,
      );
      console.log(`  image: /img/${res.ref}`);
    }
  }

}

try {
  await main();
} catch (err) {
  fail++;
  console.error("\x1b[31mFATAL\x1b[0m", err);
} finally {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  // `%` not `${RUN}%` on the email: an earlier run that died between creating its
  // character and its cleanup leaves rows the residue guard flags forever, and
  // this probe is the only writer of that prefix. cardId/lineageId patterns are
  // required too — the character sweep is keyed on those, not on the user.
  await wipeTestFootprint(pool, {
    emailLike: `subject-probe-%@local.dev`,
    cardIdLike: `imgsubj%`,
    lineageIdLike: `subject-probe-%`,
  }).catch((e) => console.error("cleanup failed:", e));
  await pool.end().catch(() => {});
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${warn} warned, ${fail} failed ===`);
  process.exit(fail > 0 ? 1 : 0);
}
