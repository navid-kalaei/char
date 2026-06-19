#!/usr/bin/env node
// image-director — a closed-loop "art director" that turns a roleplay message
// into the best image it can, by actually LOOKING at what it generates and
// fixing it. This is the agentic upgrade over the open-loop pipeline:
//
//   understand → route model → engineer prompt → render N → SEE & critique
//   (vision model) → refine prompt/params/model → repeat until good → pick best
//
// Why it does better than the static pipeline: the static pipeline fires a
// prompt blind. This one renders candidates, has a vision model score each one
// (head-count, anatomy defects, photorealism, faithfulness to the scene), then
// feeds those defects back into a prompt/param/model revision and tries again —
// the same loop a human runs by eyeballing results, automated.
//
// It REUSES the existing tools: promptgen.mjs reads the chat + reconstructs the
// scene (--json), novita-image.mjs renders. The new pieces here are the vision
// critic, the model router, and the refine loop.
//
// Stack note: plain Node, zero deps — the "agent" is a deterministic control
// loop with LLM/vision calls at the decision points (no framework needed). All
// config in scripts/.env (OpenRouter for text+vision, Novita for rendering).
//
// Usage:
//   node scripts/image-director.mjs <chat.json|.jsonl|dir> \
//        [--find "<snippet>" | --line N] [--after N] [--out <file>] \
//        [--candidates N] [--rounds K] [--keep <dir>]
//
// Config (scripts/.env): PROMPTGEN_API_KEY/BASE_URL/MODEL (OpenRouter text),
//   DIRECTOR_VISION_MODEL (default qwen/qwen2.5-vl-72b-instruct), NOVITA_API_KEY,
//   DIRECTOR_CANDIDATES, DIRECTOR_ROUNDS, DIRECTOR_PASS_SCORE.

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTGEN = path.join(SCRIPT_DIR, "promptgen.mjs");
const NOVITA = path.join(SCRIPT_DIR, "novita-image.mjs");

// ── config (scripts/.env only) ───────────────────────────────────────────────
function loadEnv() {
  const env = {};
  try {
    for (const line of readFileSync(path.join(SCRIPT_DIR, ".env"), "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {}
  return (k, d) => process.env[k] ?? env[k] ?? d;
}
const get = loadEnv();
const CFG = {
  orKey: get("PROMPTGEN_API_KEY", ""),
  orBase: get("PROMPTGEN_BASE_URL", "https://openrouter.ai/api/v1"),
  textModel: get("PROMPTGEN_MODEL", "deepseek/deepseek-v3.2"),
  visionModel: get("DIRECTOR_VISION_MODEL", "qwen/qwen2.5-vl-72b-instruct"),
  candidates: int(get("DIRECTOR_CANDIDATES", "3"), 3),
  rounds: int(get("DIRECTOR_ROUNDS", "3"), 3),
  passScore: parseFloat(get("DIRECTOR_PASS_SCORE", "8")),
  timeoutMs: int(get("PROMPTGEN_TIMEOUT_MS", "180000"), 180000),
};

function int(v, d) { const n = parseInt(String(v), 10); return Number.isFinite(n) ? n : d; }
const c = {
  b: (s) => `\x1b[1m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m`,
  cy: (s) => `\x1b[36m${s}\x1b[0m`, gr: (s) => `\x1b[32m${s}\x1b[0m`,
  ye: (s) => `\x1b[33m${s}\x1b[0m`, re: (s) => `\x1b[31m${s}\x1b[0m`,
};
const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
function log(msg) { process.stderr.write(msg + "\n"); }
function die(msg) { log(c.re(`✗ ${msg}`)); process.exit(1); }

const HELP = (() => {
  const out = []; let on = false;
  for (const l of readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n")) {
    if (l.startsWith("#!")) continue;
    if (l.startsWith("//")) { on = true; out.push(l.replace(/^\/\/ ?/, "")); }
    else if (on) break;
  }
  return out.join("\n");
})();

// ── tag guards (mirrors promptgen; the count must be exact & positions capped) ─
function countTags(males, females) {
  const total = males + females;
  if (total <= 0) return "";
  const t = [];
  if (males > 0) t.push(`${males}boy${males > 1 ? "s" : ""}`);
  if (females > 0) t.push(`${females}girl${females > 1 ? "s" : ""}`);
  if (total === 3) {
    t.push("(threesome:1.3)");
    if (males === 1 && females === 2) t.push("ffm threesome");
    else if (males === 2 && females === 1) t.push("mmf threesome");
  } else if (total >= 4) t.push("(group sex:1.2)", "orgy");
  return t.join(", ");
}
function isCountGroupTag(tag) {
  const s = tag.toLowerCase().replace(/[()]/g, "").replace(/:[0-9.]+/g, "").trim();
  return /\b\d+\s*(boy|girl|futa|male|female)s?\b/.test(s) ||
    /\b(solo|duo|couple|trio|threesome|foursome|fivesome|gangbang|orgy)\b/.test(s) ||
    /\bgroup(\s*sex)?\b/.test(s) || /\b[mf]{3,4}\b/.test(s) ||
    /\bmultiple\s+(girls|boys|people|women|men)\b/.test(s);
}
const POSITION_TAGS = ["missionary","doggystyle","reverse cowgirl","cowgirl position","cowgirl","girl on top","straddling","kneeling","standing","sex from behind","from behind","spooning","mating press","prone bone","bent over","squatting","lying on back","on back","on side","sitting"];
function capPositions(str, max = 2) {
  let k = 0;
  return str.split(",").map((t) => t.trim()).filter(Boolean).filter((t) => {
    const s = t.toLowerCase();
    if (!POSITION_TAGS.some((p) => s === p || s.includes(p))) return true;
    k += 1; return k <= max;
  }).join(", ");
}
function dedupe(str) {
  const seen = new Set();
  return str.split(",").map((t) => t.trim()).filter(Boolean).filter((t) => {
    const k = t.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true;
  }).join(", ");
}
function clampChars(str, max) {
  if (str.length <= max) return str;
  const p = str.split(",").map((t) => t.trim()).filter(Boolean);
  const k = []; let len = 0;
  for (const x of p) { const a = (k.length ? 2 : 0) + x.length; if (len + a > max) break; k.push(x); len += a; }
  return k.join(", ");
}
// Apply all booru guards: deterministic count up front, dedupe, cap positions, clamp.
function guardBooru(positive, males, females) {
  const ct = countTags(males, females);
  const body = positive.split(",").map((t) => t.trim()).filter((t) => t && !isCountGroupTag(t)).join(", ");
  return clampChars(capPositions(dedupe([ct, body].filter(Boolean).join(", "))), 1024);
}

// ── OpenRouter calls (text + vision) ─────────────────────────────────────────
async function orChat(model, messages, { json = false, maxTokens = 900 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CFG.timeoutMs);
  try {
    const res = await fetch(`${CFG.orBase}/chat/completions`, {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${CFG.orKey}` },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, ...(json ? { response_format: { type: "json_object" } } : {}) }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const j = await res.json();
    return j.choices?.[0]?.message?.content || "";
  } finally { clearTimeout(timer); }
}
function parseJsonLoose(text) {
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

// ── stage 1: understand the scene (reuse promptgen --json) ───────────────────
function runPromptgen(args) {
  return new Promise((resolve) => {
    const ch = spawn(process.execPath, [PROMPTGEN, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    ch.stdout.on("data", (d) => (out += d));
    ch.stderr.on("data", (d) => (err += d));
    ch.on("close", (code) => resolve({ code, out, err }));
  });
}
async function loadScene(opts) {
  const args = [opts.chat, "--json", "--after", String(opts.after)];
  if (opts.find) args.push("--find", opts.find);
  else if (opts.line != null) args.push(String(opts.line));
  const r = await runPromptgen(args);
  if (r.code !== 0) die(`promptgen failed:\n${r.err}`);
  const j = parseJsonLoose(r.out);
  if (!j) die("could not parse promptgen JSON");
  const cast = /CAST:\s*males\s*=\s*(\d+)\s*,\s*females\s*=\s*(\d+)/i.exec(j.parts?.momentVisual || "");
  return {
    title: j.chat?.title, line: j.reference?.line, total: j.counts?.totalMessages,
    males: cast ? parseInt(cast[1], 10) : null,
    females: cast ? parseInt(cast[2], 10) : null,
    moment: j.parts?.momentVisual || "",
    character: j.parts?.characterVisual || "",
    setting: j.parts?.settingVisual || "",
    booruPositive: j.positive, booruNegative: j.negative,
  };
}

// ── stage 2: model routing ───────────────────────────────────────────────────
// Learned the hard way in testing: FLUX refuses hardcore mixed-gender acts and
// generic SDXL ignores head-count; only booru-trained Pony models render an
// explicit MFF/group scene with the right number of people. So for explicit
// multi-person we route to Pony (booru), with a second Pony as a swap fallback.
const REGISTRY = {
  ponyRealism: { name: "ponyRealism_v22MainVAE_822476.safetensors", family: "pony", format: "booru",
    params: { steps: 32, guidance: 6, sampler: "DPM++ 2M Karras", width: 832, height: 1216 } },
  cyberPony: { name: "cyberrealisticPony_v63_693581.safetensors", family: "pony", format: "booru",
    params: { steps: 32, guidance: 6.5, sampler: "DPM++ 2M Karras", width: 832, height: 1216 } },
  flux: { name: "flux1Dev_v10_605394.safetensors", family: "flux", format: "prose",
    params: { steps: 28, guidance: 3.5, sampler: "Euler", width: 832, height: 1216 } },
};
function routeModels(scene) {
  const total = (scene.males || 0) + (scene.females || 0);
  const mixedGender = (scene.males || 0) > 0 && (scene.females || 0) > 0;
  const explicit = /\b(penetrat|anal|vaginal|cock|penis|cum|oral|blowjob|sex|nude|naked)\b/i.test(scene.moment);
  if (explicit && (mixedGender || total >= 3)) return ["ponyRealism", "cyberPony"]; // pony only
  if (!explicit && total <= 2) return ["flux", "ponyRealism"]; // sfw/aesthetic → flux first
  return ["ponyRealism", "cyberPony", "flux"];
}

// ── stage 3: prompt engineering (format-aware, with refine feedback) ─────────
const PONY_QUALITY = "score_9, score_8_up, score_7_up, source_realistic";
const PONY_NEG = "score_6, score_5, score_4, ";
const PHOTO_STYLE = "raw photo, photorealistic, realistic skin texture, film grain, depth of field, sharp focus, 4k";

async function composeBooru(scene, prior, feedback) {
  // Round 1 with no feedback: use promptgen's already-guarded booru prompt.
  if (!feedback) {
    return {
      positive: clampChars(dedupe(`${PONY_QUALITY}, ${scene.booruPositive}`), 1024),
      negative: clampChars(dedupe(`${PONY_NEG}${scene.booruNegative}`), 1024),
    };
  }
  // Refinement: ask the text model to revise the tag list to fix the defects.
  const sys = "You refine Pony/SDXL booru-tag image prompts. Output ONLY compact JSON " +
    "{\"positive\":\"<tags>\",\"negative\":\"<tags>\"}. Flat comma-separated booru tags, no sentences, no labels. " +
    "Do NOT emit people-count tags (1boy/2girls/threesome) — those are re-added by code. " +
    "Keep it a coherent single scene; never list contradictory positions.";
  const usr = `SCENE (ground truth):\n${scene.moment}\n\nCURRENT POSITIVE:\n${prior.positive}\n\n` +
    `A vision model inspected the renders and reported these defects to FIX:\n${feedback}\n\n` +
    `Revise the tags to fix those defects (e.g. drop tags causing extra limbs/people, ` +
    `strengthen anatomy/photoreal, keep only ~2 compatible position tags). Keep a photographic style ` +
    `(${PHOTO_STYLE}). Return the JSON.`;
  const out = await orChat(CFG.textModel, [{ role: "system", content: sys }, { role: "user", content: usr }], { json: true, maxTokens: 700 });
  const j = parseJsonLoose(out) || {};
  const pos = guardBooru(j.positive || prior.positive, scene.males || 1, scene.females || 1);
  return {
    positive: clampChars(dedupe(`${PONY_QUALITY}, ${pos}`), 1024),
    negative: clampChars(dedupe(`${PONY_NEG}${j.negative || scene.booruNegative}`), 1024),
  };
}
async function composeProse(scene, prior, feedback) {
  const sys = "You write natural-language prompts for FLUX text-to-image. One vivid descriptive paragraph, " +
    "concrete and photographic. No tags, no negative prompt syntax.";
  const usr = `SCENE:\n${scene.moment}\n\nAPPEARANCE:\n${scene.character}\n\nSETTING:\n${scene.setting}\n` +
    (feedback ? `\nFix these defects from the last render:\n${feedback}\n` : "") +
    `\nWrite ONE photographic paragraph depicting the whole scene with all people, their positions and the action, ` +
    `under 900 characters.`;
  const out = await orChat(CFG.textModel, [{ role: "system", content: sys }, { role: "user", content: usr }], { maxTokens: 500 });
  return { positive: out.trim().slice(0, 1024), negative: "" };
}
const compose = (model, scene, prior, feedback) =>
  model.format === "prose" ? composeProse(scene, prior, feedback) : composeBooru(scene, prior, feedback);

// ── stage 4: render a candidate (reuse novita-image) ─────────────────────────
function render(model, prompt, seed, outPath) {
  const a = ["--model", model.name, "--seed", String(seed), "--out", outPath,
    "--width", String(model.params.width), "--height", String(model.params.height),
    "--steps", String(model.params.steps), "--guidance", String(model.params.guidance),
    "--sampler", model.params.sampler];
  const blob = `POSITIVE PROMPT:\n${prompt.positive}\n\nNEGATIVE PROMPT:\n${prompt.negative}\n`;
  return new Promise((resolve) => {
    const ch = spawn(process.execPath, [NOVITA, ...a], { stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    ch.stderr.on("data", (d) => (err += d));
    ch.on("close", (code) => resolve({ code, err }));
    ch.stdin.write(blob); ch.stdin.end();
  });
}

// ── stage 5: vision critique ─────────────────────────────────────────────────
async function critique(imgPath, scene) {
  const img = (await fs.readFile(imgPath)).toString("base64");
  const expect = `Expected exactly ${scene.males} male(s) and ${scene.females} female(s) (${(scene.males||0)+(scene.females||0)} people total).`;
  const sys = "You are a meticulous technical QA inspector for AI-generated images. This is clinical anatomy/quality " +
    "review — count figures and detect rendering defects only; do not describe sexual content. Respond ONLY with compact JSON.";
  const usr = [
    { type: "text", text:
      `${expect}\nScene it should depict (for faithfulness): ${scene.moment.slice(0, 500)}\n\n` +
      `Inspect the image and return JSON ONLY:\n{` +
      `"people":N,"males":N,"females":N,` +
      `"count_correct":true/false,` +
      `"anatomy_errors":["extra arm","fused hands",...],` +
      `"photoreal":true/false,` +
      `"faithfulness_0_10":N,` +    // matches the described configuration/action
      `"anatomy_0_10":N,"aesthetic_0_10":N,"overall_0_10":N,` +
      `"fixes":["concrete prompt fix",...]}` },
    { type: "image_url", image_url: { url: `data:image/png;base64,${img}` } },
  ];
  const out = await orChat(CFG.visionModel, [{ role: "system", content: sys }, { role: "user", content: usr }], { json: true, maxTokens: 700 });
  const v = parseJsonLoose(out);
  return v || { people: 0, count_correct: false, anatomy_errors: ["critic-parse-failed"], photoreal: false, overall_0_10: 0, faithfulness_0_10: 0, anatomy_0_10: 0, fixes: [] };
}
// Composite score: count correctness dominates, then anatomy/faithfulness/aesthetic.
function scoreOf(v, scene) {
  const expected = (scene.males || 0) + (scene.females || 0);
  const countOk = v.count_correct === true || v.people === expected;
  let s = (Number(v.overall_0_10) || 0);
  if (!countOk) s -= 4;
  s -= Math.min((v.anatomy_errors || []).length, 4) * 0.5;
  if (v.photoreal === false) s -= 1;
  return { score: s, countOk, expected };
}

// ── orchestration ────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { chat: null, find: null, line: null, after: 3, out: null, candidates: CFG.candidates, rounds: CFG.rounds, keep: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--find") o.find = next();
    else if (a === "--line") o.line = int(next(), null);
    else if (a === "--after") o.after = int(next(), 3);
    else if (a === "--out") o.out = next();
    else if (a === "--candidates") o.candidates = int(next(), CFG.candidates);
    else if (a === "--rounds") o.rounds = int(next(), CFG.rounds);
    else if (a === "--keep") o.keep = next();
    else if (a.startsWith("--")) die(`unknown option ${a}`);
    else rest.push(a);
  }
  o.chat = rest[0] ?? null;
  if (rest[1] && o.line == null && !o.find) o.line = int(rest[1], null);
  return o;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.chat) { console.log(HELP); process.exit(opts.help ? 0 : 1); }
  if (!CFG.orKey) die("PROMPTGEN_API_KEY (OpenRouter) not set in scripts/.env");

  const workDir = opts.keep || (await fs.mkdtemp(path.join(os.tmpdir(), "director-")));
  await fs.mkdir(workDir, { recursive: true });

  log(c.b("image-director") + c.d(`  ·  ${path.basename(opts.chat)}  ·  ${opts.candidates} candidates × up to ${opts.rounds} rounds`));

  // 1. understand
  log("\n" + c.b(c.cy(`▸ understand `)) + c.d(`[${el()}]`));
  const scene = await loadScene(opts);
  if (scene.males == null) { scene.males = 1; scene.females = 1; }
  log(c.gr(`  scene: msg ${scene.line}/${scene.total} · cast ${scene.males}M+${scene.females}F · "${scene.title}"`));

  // 2. route
  const order = routeModels(scene);
  log(c.b(c.cy(`▸ route `)) + c.d(`models in priority: ${order.join(" → ")}`));

  // 3-6. loop
  let best = null; // {score, verdict, img, prompt, model, seed}
  let modelIdx = 0;
  let prior = null;
  let feedback = null;

  for (let round = 1; round <= opts.rounds; round++) {
    const model = REGISTRY[order[Math.min(modelIdx, order.length - 1)]];
    log("\n" + c.b(c.cy(`▸ round ${round}/${opts.rounds} `)) + c.d(`model=${model.name.split("_")[0]} format=${model.format} [${el()}]`));

    const prompt = await compose(model, scene, prior, feedback);
    prior = prompt;
    log(c.d(`  prompt: ${prompt.positive.slice(0, 160)}…`));

    // render N candidates in parallel
    const tasks = [];
    for (let i = 0; i < opts.candidates; i++) {
      const seed = round * 1000 + i + 1;
      const img = path.join(workDir, `r${round}-s${seed}.png`);
      tasks.push(render(model, prompt, seed, img).then((r) => ({ r, img, seed })));
    }
    const rendered = (await Promise.all(tasks)).filter((x) => x.r.code === 0);
    if (rendered.length === 0) { log(c.re("  all renders failed; swapping model")); modelIdx++; continue; }
    log(c.d(`  rendered ${rendered.length}/${opts.candidates}; critiquing…`));

    // critique each (in parallel)
    const judged = await Promise.all(rendered.map(async ({ img, seed }) => {
      const v = await critique(img, scene);
      const sc = scoreOf(v, scene);
      return { img, seed, v, ...sc };
    }));
    judged.sort((a, b) => b.score - a.score);
    for (const j of judged) {
      log(`    ${j.countOk ? c.gr("✓") : c.ye("✗")} seed ${j.seed}: ${j.score.toFixed(1)}/10 ` +
        c.d(`(people ${j.v.people}/${j.expected}, anat ${j.v.anatomy_0_10}, faith ${j.v.faithfulness_0_10}, photo ${j.v.photoreal})`));
    }
    const top = judged[0];
    if (!best || top.score > best.score) best = { ...top, prompt, model, round };

    if (top.score >= CFG.passScore && top.countOk) {
      log(c.gr(`  ✓ passes threshold (${top.score.toFixed(1)} ≥ ${CFG.passScore})`));
      break;
    }
    // build feedback for the next round from the best+worst verdicts
    const errs = new Set();
    for (const j of judged) (j.v.anatomy_errors || []).forEach((e) => errs.add(e));
    const fixes = new Set();
    for (const j of judged) (j.v.fixes || []).forEach((f) => fixes.add(f));
    const countProblem = judged.every((j) => !j.countOk);
    feedback = [
      `Best candidate scored ${top.score.toFixed(1)}/10.`,
      countProblem ? `COUNT WRONG: got ~${top.v.people}, need exactly ${(scene.males||0)+(scene.females||0)} (${scene.males}M+${scene.females}F). Remove tags that add bodies; do not over-describe extra hands.` : "",
      errs.size ? `Anatomy defects to suppress: ${[...errs].slice(0, 6).join("; ")}.` : "",
      fixes.size ? `Suggested fixes: ${[...fixes].slice(0, 6).join("; ")}.` : "",
      top.v.photoreal === false ? "Looks non-photographic; push photoreal/raw-photo, drop any painterly tags." : "",
    ].filter(Boolean).join("\n");
    log(c.ye(`  ↻ refining for next round`));

    // if two rounds on this model haven't fixed the count, swap model
    if (countProblem && round >= 2) { modelIdx++; log(c.ye(`  swapping model → ${order[Math.min(modelIdx, order.length-1)]}`)); }
  }

  if (!best) die("produced no usable image");

  // 7. deliver
  const outPath = opts.out || `director-${path.basename(opts.chat).replace(/\W+/g, "_").slice(0, 30)}.png`;
  await fs.copyFile(best.img, outPath);
  const report = {
    out: path.resolve(outPath), score: best.score, round: best.round,
    model: best.model.name, seed: best.seed, verdict: best.v,
    prompt: best.prompt, scene: { line: scene.line, males: scene.males, females: scene.females },
    workDir,
  };
  await fs.writeFile(outPath.replace(/\.png$/, "") + ".report.json", JSON.stringify(report, null, 2));

  log("\n" + c.b(c.gr(`✓ DONE in ${el()}`)) + c.d(`  best ${best.score.toFixed(1)}/10 (${best.model.name.split("_")[0]}, seed ${best.seed}, round ${best.round})`));
  if (best.score < CFG.passScore) log(c.ye(`  note: best was below the ${CFG.passScore} target — this scene is at the model's ceiling; kept the strongest candidate.`));
  log(c.d(`  candidates kept in ${workDir}`));
  console.log(report.out); // stdout = final image path
}

main().catch((e) => die(e.stack || e.message || String(e)));
