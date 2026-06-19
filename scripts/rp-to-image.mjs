#!/usr/bin/env node
// rp-to-image — one-shot pipeline: find a roleplay message → generate an image
// prompt for it → render the image. Orchestrates the three existing tools and
// shows, live, which stage is running and what each one produced:
//
//   [1/3] FIND     locate the message (by --find snippet or --line) in the chat
//   [2/3] PROMPT   promptgen.mjs distils it into a POSITIVE/NEGATIVE image prompt
//   [3/3] IMAGE    novita-image.mjs renders it on Novita.ai and saves the file
//
// Stages 1+2 are one promptgen call (it finds AND composes); this orchestrator
// surfaces each sub-result as its own stage so you can see what happened. Child
// process stderr is streamed through live (prefixed), so slow LLM / image calls
// show their own progress as it happens.
//
// Usage:
//   node scripts/rp-to-image.mjs <chat.json|.jsonl|dir> --model <name> \
//        [--find "<snippet>" | --line <n>] [prompt opts] [image opts]
//
// Options (forwarded to the right stage):
//   --find <text>     stage 1: pick the message containing this snippet
//   --line <n>        stage 1: pick the message at this 1-based index
//   --chat <id>       stage 1: when the path is a directory, choose the chat
//   --style <text>    stage 2: art-style modifiers for the prompt
//   --recent <n>      stage 2: recent-message window for the moment
//   --model <name>    stage 3: Novita model_name (required unless --dry-run)
//   --out <file>      stage 3: image output path
//   --width/-height/--steps/--guidance/--sampler/--seed/--num/--format
//                     stage 3: forwarded to novita-image.mjs
//   --dry-run         run stages 1-2 for real; stage 3 prints the request only
//                     (no Novita key needed) — use to verify the pipeline
//   --keep-prompt <f> also write the composed prompt to a file
//   -h, --help        show this help
//
// Config (keys/models) lives in scripts/.env — see scripts/.env.example.

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTGEN = path.join(SCRIPT_DIR, "promptgen.mjs");
const NOVITA = path.join(SCRIPT_DIR, "novita-image.mjs");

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

// ── tiny ANSI + stage helpers ────────────────────────────────────────────────
const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
};
const t0 = Date.now();
const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

function stage(n, total, name, detail) {
  process.stderr.write(
    "\n" +
      c.bold(c.cyan(`━━ Stage ${n}/${total} · ${name} `)) +
      c.dim(`[t+${elapsed()}]`) +
      (detail ? "\n" + c.dim(detail) : "") +
      "\n"
  );
}
function ok(msg) {
  process.stderr.write(c.green(`✓ ${msg}`) + "\n");
}
function die(msg) {
  process.stderr.write(c.red(`✗ ${msg}`) + "\n");
  process.exit(1);
}

/**
 * Run a child node script. Streams its stderr through ours line-by-line with a
 * dim prefix (so the user sees what each stage is doing in real time), and
 * collects stdout. Optionally writes `input` to the child's stdin.
 * Resolves { code, stdout }.
 */
function run(scriptPath, args, { input, prefix } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let errBuf = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => {
      errBuf += d.toString();
      const lines = errBuf.split("\n");
      errBuf = lines.pop() ?? "";
      for (const line of lines) {
        process.stderr.write(c.dim(`  ${prefix}│ `) + line + "\n");
      }
    });
    child.on("close", (code) => {
      if (errBuf) process.stderr.write(c.dim(`  ${prefix}│ `) + errBuf + "\n");
      resolve({ code, stdout });
    });
    if (input != null) {
      child.stdin.write(input);
      child.stdin.end();
    } else {
      child.stdin.end();
    }
  });
}

// ── arg parsing: split flags between the promptgen and novita stages ─────────
function parseArgs(argv) {
  const o = {
    chatPath: null,
    // stage 1/2 (promptgen)
    find: null,
    line: null,
    chat: null,
    style: null,
    recent: null,
    after: null,
    // stage 3 (novita)
    model: null,
    out: null,
    width: null,
    height: null,
    steps: null,
    guidance: null,
    sampler: null,
    seed: null,
    num: null,
    format: null,
    // orchestrator
    dryRun: false,
    keepPrompt: null,
    help: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--find") o.find = next();
    else if (a === "--line") o.line = next();
    else if (a === "--chat") o.chat = next();
    else if (a === "--style") o.style = next();
    else if (a === "--recent") o.recent = next();
    else if (a === "--after") o.after = next();
    else if (a === "--model") o.model = next();
    else if (a === "--out") o.out = next();
    else if (a === "--width") o.width = next();
    else if (a === "--height") o.height = next();
    else if (a === "--steps") o.steps = next();
    else if (a === "--guidance") o.guidance = next();
    else if (a === "--sampler") o.sampler = next();
    else if (a === "--seed") o.seed = next();
    else if (a === "--num") o.num = next();
    else if (a === "--format") o.format = next();
    else if (a === "--keep-prompt") o.keepPrompt = next();
    else if (a.startsWith("--")) die(`Unknown option: ${a}`);
    else rest.push(a);
  }
  o.chatPath = rest[0] ?? null;
  if (rest[1] && o.line == null && !o.find) o.line = rest[1]; // positional line
  return o;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.chatPath) {
    console.log(HELP);
    process.exit(opts.help ? 0 : 1);
  }
  // --model is optional here: if omitted, novita-image falls back to NOVITA_MODEL
  // from scripts/.env. (--dry-run never renders, so it's always fine.)

  process.stderr.write(
    c.bold("rp-to-image") + c.dim(`  ·  chat: ${path.basename(opts.chatPath)}`) + "\n"
  );

  // ── Stages 1 & 2: find + compose prompt (single promptgen --json call) ─────
  stage(1, 3, "FIND MESSAGE", "locating the target message in the chat…");
  const pgArgs = [opts.chatPath, "--json"];
  if (opts.find) pgArgs.push("--find", opts.find);
  else if (opts.line != null) pgArgs.push(String(opts.line));
  if (opts.chat) pgArgs.push("--chat", opts.chat);
  if (opts.style) pgArgs.push("--style", opts.style);
  if (opts.recent != null) pgArgs.push("--recent", String(opts.recent));
  if (opts.after != null) pgArgs.push("--after", String(opts.after));

  const pg = await run(PROMPTGEN, pgArgs, { prefix: "promptgen " });
  if (pg.code !== 0) die(`promptgen exited with code ${pg.code}`);
  let result;
  try {
    result = JSON.parse(pg.stdout);
  } catch {
    die(`Could not parse promptgen JSON output (got ${pg.stdout.length} bytes).`);
  }
  const ref = result.reference || {};
  ok(
    `Found message ${ref.line}/${result.counts?.totalMessages} ` +
      `(${ref.focalRole ?? "?"})${ref.foundBy ? ` via ${ref.foundBy}` : ""} ` +
      `in "${result.chat?.title}"`
  );

  stage(2, 3, "GENERATE PROMPT", `composed via ${result.distillation}`);
  const prompt = result.prompt;
  if (!prompt || !prompt.trim()) die("promptgen produced an empty prompt.");
  // Show the composed prompt so the user sees exactly what feeds the image step.
  process.stderr.write(c.dim("  ┄┄ composed prompt ┄┄\n"));
  process.stderr.write(prompt.replace(/^/gm, "  ") + "\n");
  ok(`Prompt ready (${result.character?.name ?? "?"}, ~${prompt.length} chars)`);
  if (opts.keepPrompt) {
    await fs.writeFile(opts.keepPrompt, prompt, "utf8");
    ok(`prompt written to ${opts.keepPrompt}`);
  }

  // ── Stage 3: render the image (pipe the prompt into novita-image) ──────────
  stage(
    3,
    3,
    "GENERATE IMAGE",
    opts.dryRun ? "dry run — request only, no API call" : `rendering on Novita (model ${opts.model})…`
  );
  const nvArgs = [];
  if (opts.model) nvArgs.push("--model", opts.model);
  if (opts.out) nvArgs.push("--out", opts.out);
  if (opts.width) nvArgs.push("--width", String(opts.width));
  if (opts.height) nvArgs.push("--height", String(opts.height));
  if (opts.steps) nvArgs.push("--steps", String(opts.steps));
  if (opts.guidance) nvArgs.push("--guidance", String(opts.guidance));
  if (opts.sampler) nvArgs.push("--sampler", opts.sampler);
  if (opts.seed != null) nvArgs.push("--seed", String(opts.seed));
  if (opts.num) nvArgs.push("--num", String(opts.num));
  if (opts.format) nvArgs.push("--format", opts.format);
  if (opts.dryRun) nvArgs.push("--dry-run");

  const nv = await run(NOVITA, nvArgs, { input: prompt, prefix: "novita    " });
  if (nv.code !== 0) die(`novita-image exited with code ${nv.code}`);

  if (opts.dryRun) {
    ok(`dry run complete in ${elapsed()} — pipeline wiring verified.`);
    return;
  }
  const files = nv.stdout.trim().split("\n").filter(Boolean);
  process.stderr.write("\n" + c.bold(c.green(`✓ DONE in ${elapsed()}`)) + "\n");
  for (const f of files) console.log(f); // stdout = saved image path(s)
}

main().catch((err) => {
  process.stderr.write(c.red(`✗ ${err.stack || err.message || err}`) + "\n");
  process.exit(1);
});
