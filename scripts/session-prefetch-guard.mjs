// Static guard: the hoisted session read on the public share-link pages stays
// hoisted, and stays safe to leave floating (audit W2).
//
//   npm run test:session-prefetch   (also part of test:guards)
//
// Why a guard and not a code review: every failure mode here is invisible to
// `tsc` AND to a passing page render.
//
//   - Drop the `.catch` in `prefetchSession` and nothing breaks until a session
//     read fails during one of the exits these pages take before awaiting it —
//     `notFound()`, the tombstone `return`, the canonical-slug redirect that
//     fires on EVERY non-canonical shared link. Measured on a dev server with a
//     forced rejection: `⨯ unhandledRejection` once per request, while the page
//     still served 308/200. Not a crash, but a phantom error report-error.ts
//     would ship to Sentry as a page failure that never happened.
//   - Make `prefetchSession` `async` and it still typechecks, still returns a
//     Promise, still renders — and quietly awaits, which is the exact serial
//     round-trip the hoist removed.
//   - Put `getSession()` back inline on a page and the round-trip returns with
//     no type error and no test failure.
//
// Scope note: this pins the four pages the audit named. A NEW public page is not
// required to prefetch (many have no exits to worry about); it is only required
// not to hand-roll the unguarded hoist, which the last check below enforces.

import { readFileSync } from "node:fs";

const HELPER_FILE = "src/lib/auth/current-user.ts";
const HELPER = "prefetchSession";

// The pages the audit measured: each resolves its subject through one or more
// sequential awaits, with exits in between, before it needs the viewer.
const PAGES = [
  // The character page's body (and its sequential awaits) live beside a thin
  // page.tsx so the Discover overlay can render the same component.
  "src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx",
  "src/app/(public)/p/[id]/[[...slug]]/page.tsx",
  "src/app/(public)/s/[id]/[[...slug]]/page.tsx",
  "src/app/(public)/u/[handle]/page.tsx",
];

let pass = 0;
const failures = [];

/** The body of a top-level `function name(...) { ... }`, braces balanced. */
function functionBody(text, name) {
  const at = text.search(new RegExp(`function\\s+${name}\\b`));
  if (at === -1) return null;
  const open = text.indexOf("{", at);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(open, i + 1);
  }
  return null;
}

const helperSrc = readFileSync(HELPER_FILE, "utf8");
const body = functionBody(helperSrc, HELPER);

if (body === null) {
  failures.push(`${HELPER_FILE} — ${HELPER}() is gone. If the hoist was reverted, delete this guard.`);
} else {
  // 1. The rejection handler. This is the whole reason the helper exists.
  if (!/\.catch\(/.test(body)) {
    failures.push(
      `${HELPER}() — MUST attach a rejection handler to the started promise. getSession() is ` +
        `allowed to reject (the ban gate never fails open) and these pages exit before awaiting ` +
        `it, so without one a failed session read surfaces as an unhandled rejection on a ` +
        `redirect. It swallows nothing: the returned promise still rejects when awaited.`,
    );
  } else {
    pass++;
  }

  // 2. It must START the read, not perform it. An `async` version typechecks,
  //    returns a Promise, and silently reinstates the serial round-trip.
  if (new RegExp(`async\\s+function\\s+${HELPER}\\b`).test(helperSrc) || /\bawait\b/.test(body)) {
    failures.push(
      `${HELPER}() — must NOT await. It exists to START getSession() and hand back the pending ` +
        `promise; awaiting here restores exactly the serialisation W2 removed, with no type error.`,
    );
  } else {
    pass++;
  }
}

// 3. Each measured page still hoists, and does not call getSession() inline.
for (const file of PAGES) {
  let src;
  try {
    src = readFileSync(file, "utf8");
  } catch {
    failures.push(`${file} — listed here but not found (moved? update PAGES)`);
    continue;
  }
  if (!new RegExp(`${HELPER}\\(\\)`).test(src)) {
    failures.push(
      `${file} — no ${HELPER}() call. This page resolves its subject through sequential awaits ` +
        `before it needs the viewer; a bare getSession() at the far end waits behind all of them.`,
    );
  } else if (/\bgetSession\(/.test(src)) {
    failures.push(
      `${file} — calls getSession() directly. That is the serial read W2 removed; use the ` +
        `already-started ${HELPER}() promise instead.`,
    );
  } else {
    pass++;
  }
}

// 4. Nobody hand-rolls the unguarded hoist elsewhere. `const x = getSession()`
//    with no `await` is a floating promise with no rejection handler — the
//    failure this whole guard is about, reintroduced in a new file.
const HOIST = /(?:const|let)\s+\w+\s*=\s*getSession\(\)/;
for (const file of PAGES) {
  const src = readFileSync(file, "utf8");
  if (HOIST.test(src)) {
    failures.push(`${file} — hand-rolled unguarded hoist; call ${HELPER}() so it carries the .catch.`);
  }
}
const helperOutsideOwnFile = HOIST.test(helperSrc.replace(body ?? "", ""));
if (helperOutsideOwnFile) {
  failures.push(`${HELPER_FILE} — an unguarded hoist outside ${HELPER}(); it must be the only one.`);
} else {
  pass++;
}

console.log(`\nsession-prefetch: ${pass} invariant(s) upheld, ${failures.length} failing`);
for (const f of failures) console.log(`  \x1b[31m✗\x1b[0m ${f}`);
console.log("");
process.exit(failures.length > 0 ? 1 : 0);
