// Static guard: a client component that starts something long-lived must stop it
// on unmount. Cheap, greppy, and it exists because a real bug shipped — the
// onboarding handle form held a debounce `setTimeout` and an in-flight
// `AbortController` with no cleanup, so navigating away (which that form does on
// success) fired a request nobody read and resolved into `setStatus` on an
// unmounted tree. `generate-wand.tsx` already had the correct pattern; nothing
// made the omission visible.
//
//   npm run test:client-cleanup
//
// SCOPE — deliberately narrow, to stay at zero false positives:
// only the primitives that keep running (or keep a listener registered) after the
// component is gone are flagged. A bare `setTimeout` for a 2-second "Copied!"
// reset is NOT flagged: it fires once, React 18 ignores a setState on an unmounted
// tree, and flagging it would bury the real hits in noise. `setTimeout` IS flagged
// when it is stored in a ref (the debounce idiom), because that is a timer the
// component intends to manage across renders.
//
// ESCAPE HATCH: a scoped `// cleanup-guard-ok: <reason>` comment on the line or
// the line above, same posture as a scoped eslint-disable.
//
// ponytail: FILE-level regex, not scope-level analysis — it asks "does this file
// tear anything down", not "is THIS controller the one torn down". A component that
// cleans up one of two subscriptions passes. Upgrade path is an AST pass (ts-morph)
// matching each primitive to a destructor in the same effect; not worth it until a
// file-level miss actually bites.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");

/** Things that outlive a render unless explicitly torn down. */
const LEAKY = [
  { re: /new AbortController\s*\(/, what: "AbortController" },
  { re: /\bsetInterval\s*\(/, what: "setInterval" },
  { re: /\.addEventListener\s*\(/, what: "addEventListener" },
  { re: /new ResizeObserver\s*\(|new IntersectionObserver\s*\(|new MutationObserver\s*\(/, what: "an Observer" },
  { re: /new EventSource\s*\(|new WebSocket\s*\(/, what: "a live connection" },
  // The debounce idiom specifically: a timer handle parked in a ref.
  { re: /useRef<[^>]*setTimeout[^>]*>|useRef<[^>]*setInterval[^>]*>/, what: "a timer held in a ref" },
];

/**
 * Evidence of teardown wired to the LIFECYCLE — i.e. an effect that returns a
 * destructor. Deliberately not "the file mentions .abort()/clearTimeout()
 * somewhere": the first version of this guard accepted exactly that and therefore
 * PASSED the leak it was written to catch, because the leaky component called
 * `.abort()` in its change handler to supersede the previous request. Cancelling
 * on the next keystroke and cancelling on unmount are different problems; only
 * the second one is a leak, and only a returned destructor proves it.
 */
const CLEANUP = [
  /return\s*\(\s*\)\s*=>/, // useEffect(() => { … return () => … })
  /=>\s*\(\s*\)\s*=>/, // useEffect(() => () => …, [])
  /return\s+function\s*\(/, // useEffect(() => { … return function () { … } })
];

const OK_COMMENT = /cleanup-guard-ok/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(p);
  }
  return out;
}

let pass = 0;
const failures = [];

/**
 * `"use client"` must be the FIRST statement in the file — a directive after any
 * other expression is not a directive, it is a string literal, and the module
 * silently stops being a client component.
 *
 * Guarded here because nothing else in the stack sees it: `tsc` is happy (a bare
 * string is a valid expression), eslint is happy, and vitest is happy because it
 * never applies the client/server boundary. Only a real `next dev` build says
 * anything — which is exactly how one shipped: the API-builder sweep inserted an
 * import above the directive in `analytics-events-client.ts`, and every page's
 * analytics bundle failed to compile until a live route 500'd.
 */
function directiveMisplaced(src) {
  if (!/["']use client["']\s*;/.test(src)) return false;
  // Strip the leading comment block / blank lines, then the directive must be first.
  const body = src.replace(/^(\s*(\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*/, "");
  return !/^["']use client["']\s*;/.test(body);
}

for (const file of walk(SRC)) {
  const src = readFileSync(file, "utf8");
  if (directiveMisplaced(src)) {
    failures.push(
      `${path.relative(ROOT, file)}:1 has "use client" AFTER another statement — ` +
        "it is a plain string there, so the file is no longer a client component",
    );
  }
  // Only client components can leak a browser primitive across unmount.
  if (!/^\s*["']use client["']/m.test(src)) continue;

  const lines = src.split("\n");
  const hits = [];
  for (const { re, what } of LEAKY) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!re.test(line)) continue;
      if (OK_COMMENT.test(line) || (i > 0 && OK_COMMENT.test(lines[i - 1] ?? ""))) continue;
      hits.push({ what, line: i + 1 });
    }
  }
  if (hits.length === 0) continue;

  const hasCleanup = CLEANUP.some((re) => re.test(src));
  const rel = path.relative(ROOT, file);
  if (hasCleanup) {
    pass++;
  } else {
    const first = hits[0];
    failures.push(`${rel}:${first.line} starts ${first.what} but the file never tears anything down`);
  }
}

for (const f of failures) console.log(`  \x1b[31m✗\x1b[0m ${f}`);
if (failures.length === 0) {
  console.log(`  \x1b[32m✓\x1b[0m ${pass} client component(s) with long-lived work all tear it down`);
}
console.log(
  `\n${failures.length === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${failures.length} failed\x1b[0m` +
    (failures.length ? "\n  Fix: cancel it in a `useEffect(() => () => …, [])`, or annotate with `// cleanup-guard-ok: <reason>`." : "")
);
if (failures.length > 0) process.exitCode = 1;
