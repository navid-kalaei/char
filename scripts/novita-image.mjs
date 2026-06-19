#!/usr/bin/env node
// novita-image — generate an image from a prompt + model via Novita.ai.
//
// Submits a text-to-image task to Novita's async API, polls until it finishes,
// and downloads the result. Designed to compose with promptgen.mjs: pipe that
// script's "POSITIVE PROMPT: … / NEGATIVE PROMPT: …" output straight in on stdin
// and this tool splits it automatically.
//
// Config comes ONLY from scripts/.env (never the repo-root .env); the key is
// NOVITA_API_KEY. Get one at https://novita.ai/settings/key-management.
//
// Usage:
//   node scripts/novita-image.mjs --model <model_name> --prompt "<text>" [opts]
//   <some prompt source> | node scripts/novita-image.mjs --model <model_name>
//
//   # compose with promptgen:
//   npm run promptgen -- <chat> --find "<snippet>" \
//     | node scripts/novita-image.mjs --model sd_xl_base_1.0.safetensors
//
// Options:
//   --model <name>     Novita model_name (required), e.g. sd_xl_base_1.0.safetensors
//   --prompt <text>    positive prompt (default: read from stdin)
//   --negative <text>  negative prompt (default: parsed from stdin, else none)
//   --out <file>       output path; with --num >1 an index is inserted
//                      (default: novita-<timestamp>.png)
//   --num <n>          number of images (default 1)
//   --width <px>       default 1024
//   --height <px>      default 1024
//   --steps <n>        default 25
//   --guidance <n>     CFG scale (default 7)
//   --sampler <name>   default "Euler a"
//   --seed <n>         default -1 (random)
//   --format <t>       png|jpeg|webp (default png)
//   --json             print the raw task result JSON
//   --dry-run          build + print the request body, don't call Novita (no key needed)
//   -h, --help         show this help
//
// Model names: list them at https://novita.ai/models (use the file/model_name).

import { promises as fs } from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

// Config loaded ONLY from scripts/.env (process env still wins for one-offs).
function loadScriptEnv() {
  const env = {};
  try {
    const raw = readFileSync(path.join(SCRIPT_DIR, ".env"), "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no scripts/.env — rely on process env */
  }
  return (k, d) => process.env[k] ?? env[k] ?? d;
}
const get = loadScriptEnv();

const CONFIG = {
  apiKey: get("NOVITA_API_KEY", ""),
  model: get("NOVITA_MODEL", ""),
  baseUrl: get("NOVITA_BASE_URL", "https://api.novita.ai"),
  pollIntervalMs: int(get("NOVITA_POLL_MS", "2000"), 2000),
  timeoutMs: int(get("NOVITA_TIMEOUT_MS", "180000"), 180000),
};

function int(v, d) {
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) ? n : d;
}
function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const HELP = (() => {
  const out = [];
  let started = false;
  for (const l of readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n")) {
    if (l.startsWith("#!")) continue;
    if (l.startsWith("//")) {
      started = true;
      out.push(l.replace(/^\/\/ ?/, ""));
    } else if (started) break;
  }
  return out.join("\n");
})();

function parseArgs(argv) {
  const o = {
    model: null,
    prompt: null,
    negative: null,
    out: null,
    num: 1,
    width: 1024,
    height: 1024,
    steps: 25,
    guidance: 7,
    sampler: "Euler a",
    seed: -1,
    format: "png",
    json: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--json") o.json = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--model") o.model = argv[++i];
    else if (a === "--prompt") o.prompt = argv[++i];
    else if (a === "--negative") o.negative = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else if (a === "--num") o.num = int(argv[++i], 1);
    else if (a === "--width") o.width = int(argv[++i], 1024);
    else if (a === "--height") o.height = int(argv[++i], 1024);
    else if (a === "--steps") o.steps = int(argv[++i], 25);
    else if (a === "--guidance") o.guidance = num(argv[++i], 7);
    else if (a === "--sampler") o.sampler = argv[++i];
    else if (a === "--seed") o.seed = int(argv[++i], -1);
    else if (a === "--format") o.format = argv[++i];
    else fail(`Unknown option: ${a}`);
  }
  return o;
}

/** Read all of stdin (returns "" if it's a TTY / nothing piped). */
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Split a prompt blob into { positive, negative }. Understands promptgen's
 * "POSITIVE PROMPT: …\n\nNEGATIVE PROMPT: …" layout (case-insensitive, also
 * accepts the shorter POSITIVE:/NEGATIVE: form); otherwise the whole text is
 * the positive prompt.
 */
function splitPromptBlob(text) {
  const t = (text || "").trim();
  if (!t) return { positive: "", negative: "" };
  const pos = t.match(/POSITIVE(?:\s+PROMPT)?\s*:\s*([\s\S]*?)(?:\n\s*NEGATIVE(?:\s+PROMPT)?\s*:|$)/i);
  const neg = t.match(/NEGATIVE(?:\s+PROMPT)?\s*:\s*([\s\S]*)$/i);
  if (pos) {
    return { positive: pos[1].trim(), negative: neg ? neg[1].trim() : "" };
  }
  return { positive: t, negative: "" };
}

async function submitTask(body) {
  const res = await fetch(`${CONFIG.baseUrl}/v3/async/txt2img`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${CONFIG.apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) fail(`Novita submit ${res.status}: ${text}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    fail(`Novita submit: unexpected response: ${text.slice(0, 300)}`);
  }
  if (!json.task_id) fail(`Novita submit: no task_id in response: ${text.slice(0, 300)}`);
  return json.task_id;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollTask(taskId) {
  const deadline = Date.now() + CONFIG.timeoutMs;
  let lastPct = -1;
  for (;;) {
    const res = await fetch(
      `${CONFIG.baseUrl}/v3/async/task-result?task_id=${encodeURIComponent(taskId)}`,
      { headers: { authorization: `Bearer ${CONFIG.apiKey}` } }
    );
    const text = await res.text();
    if (!res.ok) fail(`Novita task-result ${res.status}: ${text}`);
    const json = JSON.parse(text);
    const status = json.task?.status;
    const pct = json.task?.progress_percent;
    if (typeof pct === "number" && pct !== lastPct) {
      process.stderr.write(`\r  ${status} ${pct}%   `);
      lastPct = pct;
    }
    if (status === "TASK_STATUS_SUCCEED") {
      process.stderr.write("\n");
      return json;
    }
    if (status === "TASK_STATUS_FAILED") {
      process.stderr.write("\n");
      fail(`Novita task failed: ${json.task?.reason || "(no reason given)"}`);
    }
    if (Date.now() > deadline) {
      process.stderr.write("\n");
      fail(`Timed out after ${Math.round(CONFIG.timeoutMs / 1000)}s (status: ${status})`);
    }
    await sleep(CONFIG.pollIntervalMs);
  }
}

async function downloadTo(url, file) {
  const res = await fetch(url);
  if (!res.ok) fail(`Image download ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(file, buf);
  return buf.length;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    process.exit(0);
  }
  if (!CONFIG.apiKey && !opts.dryRun) {
    fail(
      "NOVITA_API_KEY is not set. Add it to scripts/.env (see scripts/.env.example).\n" +
        "  Get a key at https://novita.ai/settings/key-management"
    );
  }
  // --model wins; else fall back to NOVITA_MODEL from scripts/.env.
  opts.model = opts.model || CONFIG.model;
  if (!opts.model) {
    fail(
      "No model. Pass --model <model_name> or set NOVITA_MODEL in scripts/.env " +
        "(e.g. cyberrealisticPony_v63_693581.safetensors)."
    );
  }

  // Prompt: explicit flags win; otherwise parse stdin (promptgen-friendly).
  let positive = opts.prompt;
  let negative = opts.negative;
  if (!positive) {
    const piped = splitPromptBlob(await readStdin());
    positive = piped.positive;
    if (negative == null) negative = piped.negative;
  }
  if (!positive || !positive.trim()) {
    fail("No prompt. Pass --prompt \"<text>\" or pipe a prompt in on stdin.");
  }

  const fmt = ["png", "jpeg", "webp"].includes(opts.format) ? opts.format : "png";
  const body = {
    extra: { response_image_type: fmt },
    request: {
      model_name: opts.model,
      prompt: positive.trim(),
      negative_prompt: (negative || "").trim(),
      width: opts.width,
      height: opts.height,
      image_num: opts.num,
      steps: opts.steps,
      guidance_scale: opts.guidance,
      sampler_name: opts.sampler,
      seed: opts.seed,
    },
  };

  console.error("─".repeat(72));
  console.error(`model:   ${opts.model}`);
  console.error(`size:    ${opts.width}x${opts.height} · steps ${opts.steps} · cfg ${opts.guidance} · ${opts.sampler}`);
  console.error(`prompt:  ${positive.trim().slice(0, 120)}${positive.length > 120 ? "…" : ""}`);
  if (negative && negative.trim()) {
    console.error(`negative:${negative.trim().slice(0, 100)}${negative.length > 100 ? "…" : ""}`);
  }
  console.error("─".repeat(72));

  if (opts.dryRun) {
    console.error("ℹ --dry-run: not calling Novita. Request body that WOULD be sent:");
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  const taskId = await submitTask(body);
  console.error(`submitted task ${taskId}; polling…`);
  const result = await pollTask(taskId);

  if (opts.json) console.log(JSON.stringify(result, null, 2));

  const images = result.images || [];
  if (images.length === 0) fail("Task succeeded but returned no images.");

  // Output path(s). Default to a timestamped name in the cwd; insert an index
  // when more than one image comes back.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const base = opts.out || `novita-${stamp}.${fmt}`;
  const ext = path.extname(base) || `.${fmt}`;
  const stem = base.slice(0, base.length - ext.length);

  const saved = [];
  for (let i = 0; i < images.length; i++) {
    const url = images[i].image_url;
    if (!url) continue;
    const file = images.length === 1 ? base : `${stem}-${i + 1}${ext}`;
    const bytes = await downloadTo(url, file);
    saved.push({ file, bytes });
    console.error(`✓ saved ${file} (${(bytes / 1024).toFixed(0)} KB)`);
  }
  if (saved.length === 0) fail("No image_url in the task result.");
  // stdout = the saved file path(s), so this composes with other tooling.
  console.log(saved.map((s) => path.resolve(s.file)).join("\n"));
}

main().catch((err) => {
  console.error(`✗ ${err.stack || err.message || err}`);
  process.exit(1);
});
