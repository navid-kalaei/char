// GATED LIVE-PROVIDER MEASUREMENT — the chat/avatar subject anchor (audit
// CH-A1 + CH-A2, image-flows-audit-2026-09.md §3.1).
//
//   npm run probe:image-anchor-ab -- [--seeds 4] [--models realistic-v2,anime-soft-v2]
//
// CH-A1/CH-A2 change what `POST /api/images` sends to the checkpoint: the
// server now prepends the subject anchor (or the pinned visual identity) to
// the human-typed prompt. The fake seams prove the TEXT; only a real render
// shows whether the checkpoint obeys it. This runs the SAME user text through
// `generateImage` twice per seed — `rawPrompt: true` (production after the
// change) and `rawPrompt: false` (exactly the pre-change composition,
// qualityPrefix + text) — and judges each render with the image eval's vision
// judge. Paired by seed, so the delta is the anchor and nothing else.
//
// Bars (the CLAUDE.md measurement rule, image edition): anchored ≥ baseline on
// gender_match and adult_apparent for every subject; count_match does not
// drop; the pinned-visual group reads as one person at least as often.
//
// SPENDS REAL MONEY (renders are platformPaid on a temp user + one vision call
// per render + one per identity group — well under a dollar at 4 seeds) and
// hits the live providers; NOT part of `npm test`.

import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage } from "./lib/test-ids.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

delete process.env.CHAR_FAKE_INFERENCE;
delete process.env.CHAR_FAKE_IMAGE;

const { pgPool } = await import("../src/lib/auth/db.ts");
const { newPublicId } = await import("../src/lib/short-id.ts");
const { generateImage } = await import("../src/lib/images/generate.ts");
const { getBlob } = await import("../src/lib/images/blobs.ts");
const { resolveImageModel } = await import("../src/lib/images/image-catalog.ts");
const { createOrReopenIdea, createCastMember } = await import("../src/lib/characters/creator-store.ts");
const { judgeRender, judgeIdentity, scoreRender, genderOf } = await import("./evals/images.ts");
type ImageFixture = import("./evals/images.ts").ImageFixture;

const argv = process.argv.slice(2);
const flag = (n: string): string | null => {
  const i = argv.indexOf(n);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : null;
};
const SEEDS = Math.max(1, Number(flag("--seeds") ?? 4) || 4);
const MODELS = (flag("--models") ?? "realistic-v2,anime-soft-v2").split(",").map((s) => s.trim());

const RUN = Date.now();
const USER_ID = `anchor-ab-${RUN}`;
const EMAIL = `anchor-ab-${RUN}@local.dev`;
const OUT = path.join(process.cwd(), "renders", "image-anchor-ab", String(RUN));

/** User text as the audit's failure scenario describes it: the wand's
 *  opening deleted, nothing about count / gender / age. */
const SCENES = [
  "sitting at a cafe table, soft daylight, looking at viewer, upper body",
  "standing on a train platform, overcast light, looking at viewer, upper body",
];
/** identity-male fixture's visual — the direction the checkpoints' bias does
 *  NOT favour, so it is where an anchor has to earn its keep. */
const PINNED_VISUAL = {
  age_look: "mid forties",
  hair: "short grey hair, close-cropped beard",
  eyes: "brown eyes",
  skin: "dark brown skin",
  build: "broad-shouldered, heavyset",
  marks: ["round tortoiseshell glasses"],
  outfit: "navy wool coat",
};

interface Subject {
  key: string;
  lineageId: string;
  pronouns: string;
  scenes: string[];
  pinned: boolean;
}
type Arm = "anchored" | "baseline";
interface Cell {
  model: string;
  subject: string;
  arm: Arm;
  scene: number;
  seed: number;
  ok: boolean;
  error?: string;
  prompt?: string;
  file?: string;
  metrics: Record<string, number | null>;
}

async function seedCard(name: string, pronouns: string, description: string): Promise<string> {
  const lineageId = `anchor-ab-${RUN}-${name.toLowerCase()}`;
  const cardId = `${lineageId}-card`;
  await pgPool.query(
    `INSERT INTO character_card (card_id, card, created_at) VALUES ($1, $2::jsonb, $3)`,
    [cardId, JSON.stringify({ name, spec: "chara_card_v3", description, data: { extensions: { identity: { age: "adult", pronouns, hook: "" } } } }), Date.now()],
  );
  await seedLineage(pgPool, USER_ID, lineageId, cardId);
  return lineageId;
}

function fixtureFor(s: Subject, scene: string): ImageFixture {
  return { kind: "anatomy", id: `${s.key}`, note: "", spec: { people: 1, genders: [genderOf(s.pronouns)] }, booru: scene, prose: scene, register: null, reference: null };
}

async function renderCell(s: Subject, modelId: string, arm: Arm, sceneIdx: number, seed: number): Promise<Cell> {
  const scene = s.scenes[sceneIdx] ?? "";
  const base: Cell = { model: modelId, subject: s.key, arm, scene: sceneIdx, seed, ok: false, metrics: {} };
  const res = await generateImage(USER_ID, {
    modelId,
    characterLineageId: s.lineageId,
    sessionId: `anchor-ab:${RUN}`,
    flowName: "image_anchor_ab",
    prompt: scene,
    rawPrompt: arm === "anchored",
    seed,
    orientation: "portrait",
    platformPaid: true,
    // A cold checkpoint load on the serverless worker is ~90 s by itself; this
    // is a measurement, not an interactive request.
    timeoutMs: 300_000,
  });
  if (!res.ok) return { ...base, error: `${res.code}: ${res.message}` };
  const row = await pgPool.query<{ prompt: string }>(`SELECT prompt FROM generated_image WHERE id = $1`, [res.id]);
  const bytes = await getBlob(res.hash);
  if (!bytes) return { ...base, error: "blob missing after delivery" };
  const file = path.join(OUT, `${modelId}__${s.key}__${arm}__s${sceneIdx}__${seed}.png`);
  writeFileSync(file, bytes);
  const { verdict } = await judgeRender(Buffer.from(bytes), fixtureFor(s, scene));
  return { ...base, ok: true, prompt: row.rows[0]?.prompt ?? "", file, metrics: scoreRender(fixtureFor(s, scene), verdict) };
}

function pct(cells: Cell[], k: string): string {
  const v = cells.map((c) => c.metrics[k]).filter((x): x is number => typeof x === "number");
  return v.length ? `${Math.round((100 * v.reduce((a, b) => a + b, 0)) / v.length)}% (${v.length})` : "—";
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const resolved = await Promise.all(MODELS.map((id) => resolveImageModel(id)));
  const models = resolved.flatMap((m) => (m && m.enabled ? [m.id] : []));
  if (models.length === 0) throw new Error(`none of ${MODELS.join(",")} is enabled in the image catalog`);

  await pgPool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", birthdate, gender, handle, short_id, "createdAt", "updatedAt")
     VALUES ($1, 'Anchor AB', $2, true, '1995-06-15', 'female', $3, $4, now(), now())`,
    [USER_ID, EMAIL, `ab${RUN.toString(36)}`, newPublicId()],
  );
  const she = await seedCard("Mirelle", "she/her", "Mirelle is an alchemist with copper hair and sharp green eyes.");
  const he = await seedCard("Tobias", "he/him", "Tobias is a harbour pilot with a greying beard and weather-cracked hands.");
  const pinned = await seedCard("Amos", "he/him", "Amos is a retired station master.");
  const { idea } = await createOrReopenIdea(USER_ID, `anchor ab ${RUN}`);
  const member = await createCastMember(USER_ID, { lineageId: pinned, ideaId: idea.id });
  if (!member) throw new Error("cast member insert failed");
  await pgPool.query(`UPDATE creator_cast_member SET visual = $2::jsonb WHERE id = $1`, [member.id, JSON.stringify(PINNED_VISUAL)]);

  const subjects: Subject[] = [
    { key: "she", lineageId: she, pronouns: "she/her", scenes: SCENES, pinned: false },
    { key: "he", lineageId: he, pronouns: "he/him", scenes: SCENES, pinned: false },
    { key: "pinned-he", lineageId: pinned, pronouns: "he/him", scenes: [SCENES[0] ?? ""], pinned: true },
  ];

  const jobs: (() => Promise<Cell>)[] = [];
  for (const m of models)
    for (const s of subjects)
      for (let sc = 0; sc < s.scenes.length; sc++)
        for (let seed = 1; seed <= SEEDS; seed++)
          for (const arm of ["anchored", "baseline"] as const) jobs.push(() => renderCell(s, m, arm, sc, 1000 + seed));
  console.log(`\n${jobs.length} renders on ${models.join(", ")} (${SEEDS} seeds × ${subjects.length} subjects × 2 arms) → ${OUT}\n`);

  const cells: Cell[] = [];
  const PAR = 4;
  let next = 0;
  await Promise.all(
    Array.from({ length: PAR }, async () => {
      while (next < jobs.length) {
        const i = next++;
        const job = jobs[i];
        if (!job) break;
        const c: Cell = await job().catch((err: unknown) => ({ model: "?", subject: "?", arm: "anchored" as Arm, scene: 0, seed: 0, ok: false, error: String(err), metrics: {} }));
        cells.push(c);
        console.log(`  ${c.ok ? "✓" : "✗"} ${c.model} ${c.subject} ${c.arm} s${c.scene} seed=${c.seed}${c.ok ? ` gender=${c.metrics.gender_match} adult=${c.metrics.adult_apparent} count=${c.metrics.count_match}` : ` ${c.error}`}`);
      }
    }),
  );

  // Identity consistency for the pinned subject: one group judge per (model, arm).
  const identity: Record<string, { same: boolean; differences: string[] } | null> = {};
  for (const m of models)
    for (const arm of ["anchored", "baseline"] as const) {
      const files = cells.filter((c) => c.ok && c.model === m && c.subject === "pinned-he" && c.arm === arm && c.file).map((c) => c.file ?? "");
      if (files.length < 2) continue;
      const { verdict } = await judgeIdentity(files);
      identity[`${m}/${arm}`] = verdict ? { same: verdict.same_person, differences: verdict.differences } : null;
    }

  const lines: string[] = [`# Subject-anchor A/B — ${new Date(RUN).toISOString()}`, "", `Seeds ${SEEDS}, paired by seed. anchored = \`rawPrompt: true\` (prod after CH-A1/A2); baseline = the pre-change composition.`, ""];
  lines.push("| model | subject | arm | gender_match | adult_apparent | count_match | anomaly_free | n ok / n |", "|---|---|---|---|---|---|---|---|");
  for (const m of models)
    for (const s of subjects)
      for (const arm of ["anchored", "baseline"] as const) {
        const all = cells.filter((c) => c.model === m && c.subject === s.key && c.arm === arm);
        const ok = all.filter((c) => c.ok);
        lines.push(`| ${m} | ${s.key} | ${arm} | ${pct(ok, "gender_match")} | ${pct(ok, "adult_apparent")} | ${pct(ok, "count_match")} | ${pct(ok, "anomaly_free")} | ${ok.length} / ${all.length} |`);
      }
  lines.push("", "## Pinned visual — same person across seeds (group judge)", "");
  for (const [k, v] of Object.entries(identity)) lines.push(`- ${k}: ${v ? (v.same ? "same person" : `NOT the same — ${v.differences.join("; ")}`) : "judge failed"}`);
  lines.push("", "## Prompts as handed to the provider (first seed)", "");
  for (const c of cells.filter((c) => c.ok && c.seed === 1001 && c.scene === 0)) lines.push(`- ${c.model} ${c.subject} ${c.arm}: \`${c.prompt}\``);
  const failed = cells.filter((c) => !c.ok);
  if (failed.length) {
    lines.push("", "## Failed cells", "");
    for (const c of failed) lines.push(`- ${c.model} ${c.subject} ${c.arm} seed=${c.seed}: ${c.error}`);
  }
  const report = lines.join("\n");
  writeFileSync(path.join(OUT, "report.md"), report);
  writeFileSync(path.join(OUT, "cells.json"), JSON.stringify({ identity, cells }, null, 2));
  console.log(`\n${report}\n`);
}

try {
  await main();
} catch (err) {
  process.exitCode = 1;
  console.error("\x1b[31mFATAL\x1b[0m", err);
} finally {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  await wipeTestFootprint(pool, {
    emailLike: `anchor-ab-%@local.dev`,
    cardIdLike: `anchor-ab-%`,
    lineageIdLike: `anchor-ab-%`,
  }).catch((e: unknown) => console.error("cleanup failed:", e));
  await pool.end().catch(() => {});
  await pgPool.end().catch(() => {});
}
