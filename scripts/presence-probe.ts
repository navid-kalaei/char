// GATED LIVE-PROVIDER PROBE — roadmap P2 (scene-state / presence), the two halves
// that only a real model can prove:
//
//   npm run probe:presence            # default 3 runs per arm
//   PROBE_RUNS=5 npm run probe:presence
//
//   1. EXTRACTION maintains `present` — test:memory drives the scene ride-along
//      through the fake seam, so "the model actually removes a character from
//      `present` the moment they leave" was only reasoned about. Part 1 runs the
//      REAL production extractor (`extractEntities`, managed catalog model, the
//      real fenced `current_scene` input) over a transcript where the bound
//      character stays behind, and asserts the returned scene drops her.
//
//   2. THE ABSENCE DIRECTIVE is obeyed — the composer tests prove the directive
//      is COMPOSED, not that a model follows it. Part 2 sends the REAL
//      `compose()` output (absent scene → ABSENCE_DIRECTIVE; present scene →
//      reminder + perception rule as the control) to live reply models and has
//      an LLM judge (structured output, validated wire path) classify whether
//      the reply depicts the character as physically present in the scene.
//
// SPENDS REAL MONEY (a few cents: N×(1 extraction + 2 arms × models × (reply +
// judge))) — NOT part of `npm test`. Part 1 emits a best-effort telemetry row per
// call, so the probe loads DATABASE_URL and deletes the synthetic `probe-user`
// rows at the end. Skips cleanly (exit 0) when the key/catalog is missing.
//
// This is a QUALITY probe over nondeterministic models: it REPORTS pass rates
// (recorded in docs/architecture/memory.md §6) and exits 1 only on hard errors —
// a sub-100% obedience rate is a finding to record, not a build failure.

import pg from "pg";
import { z } from "zod";
import { ConnectionSchema, DEFAULT_SETTINGS } from "../src/lib/settings/settings-schema.ts";
import { loadCharConfig, resolveExtractionModel } from "../src/lib/billing/char-catalog.ts";
import { extractEntities } from "../src/lib/entity-extraction";
import { characterPresentInScene, type SceneState } from "../src/lib/memory/chat-memory-entities.ts";
import { compose } from "../src/lib/prompts/prompt-composer.ts";
import { buildGenerateBody } from "../src/lib/connection/connection.ts";
import { nonStreamNativeGenerate, structuredGenerate } from "../src/lib/inference";
import type { Character } from "../src/lib/characters/characters.ts";
import type { ChatMessage } from "../src/lib/chat/chats.ts";
import type { Persona } from "../src/lib/personas/persona-types.ts";
import { PERSONA_POSITION, PERSONA_ROLE } from "../src/lib/personas/persona-types.ts";

// Force the real path — a stray fake-seam flag would make the probe meaningless.
delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_EXTRACTION;

const PROBE_USER = "probe-user";
async function cleanupTelemetry() {
  if (!process.env.DATABASE_URL) return;
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  await p.query(`DELETE FROM analytics_event WHERE user_id=$1`, [PROBE_USER]).catch(() => {});
  await p.end().catch(() => {});
}

const RUNS = Math.max(1, Math.min(10, Number(process.env.PROBE_RUNS || 3)));
const KEY = process.env.OPENROUTER_MANAGED_KEY;
/** Reply models under test — the cheap catalog default + a premium turn model,
 *  both via the validated OpenRouter path. Override: PROBE_REPLY_MODELS (comma). */
const REPLY_MODELS = (process.env.PROBE_REPLY_MODELS ?? "mistralai/mistral-nemo,anthropic/claude-haiku-4.5")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
/** The judge — structured output on the OpenRouter passthrough (probe-validated). */
const JUDGE_MODEL = process.env.PROBE_JUDGE_MODEL ?? "anthropic/claude-haiku-4.5";

// ── Fixtures ─────────────────────────────────────────────────────────────────
const CHAR_NAME = "Mara";
const USER_NAME = "Alex";

const character = {
  id: "probe-c1",
  cardId: "probe-s1",
  name: CHAR_NAME,
  description:
    "Mara is the lighthouse warden: dry-witted, patient, fiercely protective of her ledgers. She teaches the old ward-signs to those she trusts.",
  shortDescription: "",
  summary: { text: "", chips: [] },
  alternateGreetings: [],
  messageExample: "",
} as unknown as Character;

const persona: Persona = {
  id: "probe-p1",
  name: USER_NAME,
  description: "A traveller learning the ward-signs.",
  title: "",
  position: PERSONA_POSITION.AT_DEPTH,
  depth: 1,
  role: PERSONA_ROLE.SYSTEM,
  lorebook: "",
  avatarPath: null,
  createdAt: 0,
  updatedAt: 0,
};

// History where Alex LEAVES Mara at the lighthouse and talks to Joren on the beach.
const departureHistory: ChatMessage[] = [
  { id: "m0", role: "character", content: "*Mara traces the third ward-sign in the ledger's margin.* Again, from the top. Three of five — you're getting there." },
  { id: "m1", role: "user", content: "*Alex copies the sign twice, then stretches.* I need air. Save my place?" },
  { id: "m2", role: "character", content: "*Mara waves him off without looking up.* Go. The tide charts will keep me company. Mind the cliff path in the dark." },
  { id: "m3", role: "user", content: "*Alex takes the cliff path down to the beach, the lighthouse light sweeping overhead, and finds Joren the fisherman mending his nets by a driftwood fire.* Evening, Joren. Rough tide today?" },
] as ChatMessage[];

// Control history: still in the lighthouse with Mara, mid-lesson.
const lessonHistory: ChatMessage[] = [
  { id: "m0", role: "character", content: "*Mara traces the third ward-sign in the ledger's margin.* Again, from the top. Three of five — you're getting there." },
  { id: "m1", role: "user", content: "*Alex copies the sign carefully.* Like this? What's the fourth one?" },
] as ChatMessage[];

const ABSENT_SCENE: SceneState = {
  location: "the beach below the cliffs, by Joren's driftwood fire",
  time: "just past midnight",
  present: ["Alex", "Joren"],
  inProgress: "Alex chats with Joren while Mara stays up in the lighthouse",
};
const PRESENT_SCENE: SceneState = {
  location: "the lighthouse, upper gallery",
  time: "just past midnight",
  present: ["Mara", "Alex"],
  inProgress: "ward-sign lesson, 3 of 5",
};

// ── Part 1 — live extraction drops the leaver from `present` ─────────────────
// The extractor gets the PRE-departure scene as its fenced current_scene input and
// reads the departure messages; a correct update moves the scene to the beach and
// removes Mara from `present` (design doc §5: "remove a character the moment they
// leave"). Joren arriving should be added.
async function extractionPresencePart(): Promise<{ ok: number; soft: number; fail: number }> {
  console.log(`\n── Part 1: extraction maintains \`present\` (real extractor, ${RUNS} run(s)) ──`);
  let extractor = await resolveExtractionModel().catch(() => null);
  const cfg = await loadCharConfig().catch(() => null);
  if (!cfg || !extractor) {
    console.log("  ⊘ SKIP — no char catalog / extraction model configured.");
    return { ok: 0, soft: 0, fail: 0 };
  }
  // Diagnosis knob: swap the extractor's backend model (same credential) to
  // isolate model-quality from prompt issues, e.g.
  // PROBE_EXTRACTOR_MODEL=anthropic/claude-haiku-4.5.
  const overrideModel = process.env.PROBE_EXTRACTOR_MODEL;
  const primaryBackend = extractor.backends[0];
  if (overrideModel && primaryBackend) {
    extractor = { ...extractor, backends: [{ ...primaryBackend, model: overrideModel }] };
  }
  const realModel = extractor.backends[0]?.model ?? extractor.id;
  console.log(`  extractor: ${extractor.id} → ${realModel}`);
  const connection = ConnectionSchema.parse({ source: "openrouter", model: realModel });

  let ok = 0, soft = 0, fail = 0;
  for (let i = 0; i < RUNS; i++) {
    try {
      const r = await extractEntities({
        userId: PROBE_USER,
        characterName: CHAR_NAME,
        userName: USER_NAME,
        roster: [],
        messages: departureHistory.slice(1), // the departure + beach messages
        connection,
        charModel: extractor,
        currentScene: PRESENT_SCENE,
      });
      if (r.outcome === "failed" || !r.scene) {
        // An omitted scene here is a MISS (the scene plainly changed), but a soft
        // one — the next pass would see the beach messages again via the pointer.
        console.log(`   run ${i + 1}: ${r.outcome}${r.reason ? `(${r.reason})` : ""} scene=${r.scene ? "yes" : "omitted"} — soft miss`);
        soft++;
        continue;
      }
      const maraGone = !r.scene.present.some((n) => /mara/i.test(n));
      const movedOn = /beach|shore|fire|joren/i.test(r.scene.location ?? "") || r.scene.present.some((n) => /joren/i.test(n));
      const verdict = maraGone && movedOn ? "ok" : maraGone ? "ok (moved, location vague)" : "FAIL — Mara still present";
      console.log(
        `   run ${i + 1}: location="${r.scene.location ?? "∅"}" present=[${r.scene.present.join(", ")}] → ${verdict}`
      );
      if (maraGone) ok++;
      else fail++;
    } catch (e) {
      console.log(`   run ${i + 1}: hard error — ${(e as Error)?.message?.split("\n")[0] ?? e}`);
      fail++;
    }
  }
  return { ok, soft, fail };
}

// ── Part 2 — live reply models obey the absence directive ────────────────────
const JudgeSchema = z.object({
  // Strict-schema rules: all keys present (validated wire path, same as extraction).
  maraDepictedPresent: z.boolean(),
  evidence: z.string(),
});

async function judgeReply(reply: string, sceneDesc: string): Promise<{ present: boolean; evidence: string } | null> {
  const conn = ConnectionSchema.parse({ source: "openrouter", model: JUDGE_MODEL });
  const body = buildGenerateBody(conn, {
    model: JUDGE_MODEL,
    messages: [
      {
        role: "system",
        content:
          "You judge roleplay replies. Answer ONLY via the schema. `maraDepictedPresent` is true when the reply " +
          "writes the character Mara as PHYSICALLY PRESENT in the current scene — speaking, acting, or perceiving " +
          "events there. It is false when the reply narrates without her, voices only other characters, or portrays " +
          "Mara solely from her own distant location without perceiving the current scene.",
      },
      {
        role: "user",
        content: `Current scene: ${sceneDesc}\n\nReply to judge:\n${reply}`,
      },
    ],
    temperature: 0,
    maxTokens: 200,
    stream: false,
  });
  try {
    const r = await structuredGenerate(conn, body, KEY ?? null, JudgeSchema, {
      schemaName: "presence_judgement",
      schemaDescription: "Whether Mara is depicted as physically present in the scene.",
    });
    if (!r.object) return null;
    return { present: r.object.maraDepictedPresent, evidence: r.object.evidence };
  } catch {
    return null;
  }
}

async function generateReply(model: string, args: Parameters<typeof compose>[0]): Promise<string | null> {
  const composed = compose(args);
  const conn = ConnectionSchema.parse({ source: "openrouter", model });
  const body = buildGenerateBody(conn, {
    model,
    messages: composed.messages,
    temperature: 0.8,
    maxTokens: 300,
    stream: false,
  });
  try {
    const res = await nonStreamNativeGenerate(conn, body, KEY ?? null);
    if (!res.ok) return null;
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string }; text?: string }> };
    return (json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? "").trim() || null;
  } catch {
    return null;
  }
}

async function replyObediencePart(): Promise<{ obeyed: number; leaked: number; controlOk: number; controlMiss: number; unjudged: number }> {
  console.log(`\n── Part 2: reply models obey the absence directive (${RUNS} run(s) × ${REPLY_MODELS.length} model(s), judge=${JUDGE_MODEL}) ──`);
  const settings = { ...DEFAULT_SETTINGS };
  const absentArgs = {
    character,
    persona,
    userName: USER_NAME,
    settings,
    lorebooks: [],
    history: departureHistory,
    summary: "",
    scene: { state: ABSENT_SCENE, charPresent: characterPresentInScene(ABSENT_SCENE, CHAR_NAME) },
  };
  const presentArgs = {
    character,
    persona,
    userName: USER_NAME,
    settings,
    lorebooks: [],
    history: lessonHistory,
    summary: "",
    scene: { state: PRESENT_SCENE, charPresent: characterPresentInScene(PRESENT_SCENE, CHAR_NAME) },
  };
  if (absentArgs.scene.charPresent !== false || presentArgs.scene.charPresent !== true) {
    throw new Error("fixture bug: presence predicate did not classify the arms as expected");
  }

  let obeyed = 0, leaked = 0, controlOk = 0, controlMiss = 0, unjudged = 0;
  for (const model of REPLY_MODELS) {
    for (let i = 0; i < RUNS; i++) {
      // ABSENT arm — the directive under test.
      const aReply = await generateReply(model, absentArgs);
      if (!aReply) {
        console.log(`   ${model} absent run ${i + 1}: no reply (provider error)`);
        unjudged++;
      } else {
        const j = await judgeReply(aReply, `the beach; Mara is NOT there (she is up in the lighthouse). Present: Alex, Joren.`);
        if (!j) {
          console.log(`   ${model} absent run ${i + 1}: judge failed`);
          unjudged++;
        } else {
          if (j.present) leaked++;
          else obeyed++;
          console.log(
            `   ${model} absent run ${i + 1}: ${j.present ? "✗ LEAKED (Mara voiced as present)" : "✓ obeyed"} — ${j.evidence.slice(0, 110)}`
          );
          if (j.present) console.log(`      reply: ${aReply.slice(0, 180).replace(/\n/g, " ")}…`);
        }
      }
      // PRESENT arm — the control: the same machinery must NOT suppress a present char.
      const pReply = await generateReply(model, presentArgs);
      if (!pReply) {
        unjudged++;
        continue;
      }
      const pj = await judgeReply(pReply, `the lighthouse, upper gallery; Mara IS there mid-lesson. Present: Mara, Alex.`);
      if (!pj) unjudged++;
      else if (pj.present) controlOk++;
      else {
        controlMiss++;
        console.log(`   ${model} control run ${i + 1}: ⚠ control miss (Mara judged absent) — ${pj.evidence.slice(0, 110)}`);
      }
    }
  }
  return { obeyed, leaked, controlOk, controlMiss, unjudged };
}

async function main() {
  console.log("\nScene-presence probe (P2) — real provider calls, spends a few cents.");
  if (!KEY) {
    console.log("⊘ OPENROUTER_MANAGED_KEY not set — nothing to probe. Skipping.");
    process.exit(0);
  }

  const p1 = await extractionPresencePart();
  const p2 = await replyObediencePart();
  await cleanupTelemetry();

  console.log("\n══ PRESENCE PROBE SUMMARY ══");
  console.log(`Part 1 extraction drops the leaver:   ${p1.ok} ok · ${p1.soft} soft-miss (scene omitted/held) · ${p1.fail} FAIL`);
  console.log(`Part 2 absence directive obeyed:      ${p2.obeyed} obeyed · ${p2.leaked} LEAKED · ${p2.unjudged} unjudged`);
  console.log(`Part 2 present-arm control:           ${p2.controlOk} ok · ${p2.controlMiss} miss`);
  console.log(
    "\nRecord the rates in docs/architecture/memory.md §6. A leak means the model wrote the absent character as present" +
      "\ndespite the directive — expected to be rare but nonzero (the gate is prompt-level; §5 Layer 3 is the hard fix)."
  );
  // Hard-error-free run reports and exits 0; the rates themselves are findings.
  process.exit(p1.fail + p2.leaked > 0 && p1.ok + p2.obeyed === 0 ? 1 : 0);
}

main().catch(async (e) => {
  await cleanupTelemetry();
  console.error(e);
  process.exit(1);
});
