// Static guard test: every provider call carries an AbortSignal (fragility sweep #22).
//
//   npm run test:provider-signal
//
// The invariant: `nonStreamNativeGenerate` and `structuredGenerate` take an OPTIONAL
// signal, which the AI SDK forwards as `abortSignal`. Omit it and the call waits on
// the socket FOREVER — there is no default and no internal timeout. That is not a
// slow request, it is a permanently pinned worker:
//
//   • the memory pipeline (summariser + entity extraction) runs from a job worker
//     with no deadline of its own, and its retry backoff never fires because the
//     call never returns;
//   • the health probe MEASURES latency around the call, so a hang corrupts the very
//     report it produces, and stalls every backend queued behind it;
//   • the connection-test route declares no maxDuration, so the user's request hangs.
//
// Item #8 fixed the first call site (task-executor) with `AbortSignal.timeout(ms)`;
// #22 was the same bug at eight more. This guard is what stops a ninth: it reads the
// source and fails if any call site omits the signal, so the fix can't silently rot
// as new provider calls are added.
//
// Background: docs/archive/reviews/fragility-sweep-2026-07-19.md #8, #22.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const SCAN_DIRS = ["src/lib", "src/app"];

// The provider entry points that accept an optional AbortSignal.
//   nonStreamNativeGenerate(conn, body, key, signal)  — 4th positional arg
//   structuredGenerate(conn, body, key, schema, opts) — opts.signal
const CALLS = [
  { fn: "nonStreamNativeGenerate", how: "4th argument" },
  { fn: "structuredGenerate", how: "opts.signal" },
];

// The definitions themselves (and their re-export barrel) name the function without
// calling it — scanning them would report the declaration as a violation.
const SKIP = ["src/lib/inference/provider.ts", "src/lib/inference/index.ts"];

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

function* walkTs(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) yield* walkTs(full);
    else if (/\.tsx?$/.test(e)) yield full;
  }
}

/** Strip line + block comments so a function name inside prose isn't read as a call. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * Extract the full argument text of each `fn(...)` call, balancing parens so nested
 * calls and object literals don't truncate it. Returns one string per call site,
 * paired with the 1-indexed line the call starts on.
 */
function callArgs(src, fn) {
  const out = [];
  const re = new RegExp(`\\b${fn}\\s*\\(`, "g");
  let m;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (c === "(") depth++;
      else if (c === ")") depth--;
      i++;
    }
    out.push({ args: src.slice(re.lastIndex, i - 1), line: src.slice(0, m.index).split("\n").length });
  }
  return out;
}

console.log("\n  provider calls carry an AbortSignal (#22):");

let scanned = 0;
let sites = 0;
const unsignalled = [];
for (const dir of SCAN_DIRS) {
  for (const file of walkTs(dir)) {
    const rel = file.replace(/\\/g, "/");
    if (SKIP.includes(rel)) continue;
    const raw = readFileSync(file, "utf8");
    // Cheap pre-filter before the (more expensive) comment strip + paren balance.
    if (!CALLS.some((c) => raw.includes(c.fn))) continue;
    scanned++;
    const src = stripComments(raw);
    for (const { fn, how } of CALLS) {
      for (const { args, line } of callArgs(src, fn)) {
        sites++;
        // A signal is present iff the call mentions one. Accept any of the sanctioned
        // spellings: AbortSignal.timeout(), a controller's .signal, or a `signal`
        // key/variable threaded down from the caller. Deliberately NOT \bsignal\b —
        // that misses `AbortSignal.timeout()`, since the S has no word boundary
        // before it. (This guard's first run failed on exactly that.)
        if (!/signal/i.test(args)) unsignalled.push(`${rel}:${line} ${fn}() — no ${how}`);
      }
    }
  }
}

check(
  `every provider call site passes a signal (${sites} sites across ${scanned} files)`,
  unsignalled.length === 0,
  unsignalled.join("; "),
);
// Guard the guard: if a refactor renames these functions, the scan above silently
// finds nothing and "passes". Assert it actually saw the call sites it exists for.
check(`the scan found call sites to check (found ${sites})`, sites > 0, "regex/rename drift — this guard is inert");

console.log(`\n  ${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`);
if (fail > 0) {
  console.log("\nViolations:");
  for (const f of failures) console.log(`  \x1b[31m✗\x1b[0m ${f}`);
  process.exitCode = 1;
}
