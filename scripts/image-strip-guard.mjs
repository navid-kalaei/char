// Static guard: the thumbnail-strip tile vocabulary has ONE declaration, and
// every picker row emits its cells in ONE order.
//
//   npm run test:image-strips
//
// Five surfaces show a row of generated-image thumbs — the chat filmstrip, the
// studio library strip, the character image library, the creator's portrait rail
// and the cast Ready card. Their LAYOUT is legitimately different (fixed
// quarters, flex-1, a scroll track, a wrapping row, a two-column grid), so there
// is deliberately no shared strip component. What must not differ is:
//
//   1. the two NON-thumb cells — the dashed "arriving" tile and the dashed "+N"
//      door — which are declared only in components/images/image-states.tsx;
//   2. the reading order of a PICKER row: arriving, then here, then the door.
//      `[action] → pending → thumbs → +N`, with "+N" in the terminator seat.
//
// Both rules already existed as prose in source comments, and both drifted
// anyway (2026-09-17/18): the cast strip emitted "+N" BEFORE its placeholders so
// ordering a batch shoved the door into the middle of the row; the chat
// filmstrip shipped the scrimmed-thumbnail "+N" that an owner call had rejected
// on another strip in August; and four modules hand-rolled a pending tile, one
// of them 364 lines below the shared component's own export. A rule written in a
// comment is a rule nothing enforces — that is what this file is for.
//
// A TRANSCRIPT row is not a picker: the studio thread appends a turn's images
// chronologically, so its pending tiles correctly TRAIL. Those files are listed
// in TRANSCRIPTS with a reason and are exempt from the order rule only.
//
// ESCAPE HATCH: a scoped `// image-strip-ok: <reason>` comment on the line or
// the line above, same posture as a scoped eslint-disable.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");

/** The ONE module allowed to declare the shared cells. */
const HOME = "src/components/images/image-states.tsx";

/** Picker rows: file → the component function whose body holds the row. */
const PICKERS = [
  ["src/app/chats/[id]/chat-header.tsx", "GalleryFilmstrip"],
  ["src/components/images/image-library.tsx", "ImageFilmstrip"],
  ["src/components/images/image-library.tsx", "CharacterImageLibrary"],
  ["src/app/(app)/ideas/build-portrait-rail.tsx", "PortraitCandidateGrid"],
  ["src/app/(app)/ideas/build-ready-portrait.tsx", "PortraitStrip"],
  // The sidebar's "YOUR LATEST" row — a sixth strip this guard found on its
  // first run, hand-rolling a pending tile AND trailing it behind the thumbs.
  ["src/components/nav-images.tsx", "YourLatestCard"],
  // The public character hero's gallery teaser. Nothing renders on a public
  // page, so it has no arriving cell — only thumbs and the "+N" door, which
  // still has to hold the terminator seat.
  ["src/components/community/character-hero-art.tsx", "GalleryStrip"],
];

/** Chronological rows — pending correctly trails. Exempt from the ORDER rule. */
const TRANSCRIPTS = {
  "src/components/studio/studio-thread.tsx": "a turn's images append in order; the row is a transcript, not a picker",
};

const OK = /image-strip-ok/;

/** A hand-rolled ARRIVING tile: an aria-label claiming an image is being made. */
const HANDROLLED_PENDING = /aria-label=\{?["'`][^"'`]*(?:generating image|image is rendering|waiting to generate)/i;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".tsx") && !full.endsWith(".test.tsx")) out.push(full);
  }
  return out;
}

/** The source of one top-level `function Name(…)` declaration, up to the next
 *  top-level declaration (or EOF).
 *
 *  NOT `indexOf("\n}")`: a component whose props carry an inline type ends its
 *  destructuring with `}: {` at column 0, so that cut the body off after ~80
 *  characters and every marker below read as absent. The first version of this
 *  guard did exactly that and passed all six strips without checking one of
 *  them — including the drift it was written for. Hence `markers` below, which
 *  turns "I found nothing to compare" into a failure instead of a tick. */
function componentBody(text, name) {
  const start = text.search(new RegExp(`^(?:export )?function ${name}\\(`, "m"));
  if (start < 0) return null;
  const after = text.slice(start + 1);
  const next = after.search(/^(?:export )?(?:async )?(?:function|const|class|type|interface) /m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

/** Where the row's THUMBS start. A strip renders them either as a bare `<img>`
 *  or as a thumb component inside a `.map(` over its images, so match both and
 *  take whichever comes first. (`<img` alone missed CharacterImageLibrary,
 *  which maps to <ImageTile>.) */
function thumbIndex(body) {
  const found = [body.indexOf("<img")];
  const m = body.match(/\b(?:images|thumbs|shown|visible|ordered|candidates)\.map\(/);
  if (m && m.index !== undefined) found.push(m.index);
  const real = found.filter((n) => n >= 0);
  return real.length ? Math.min(...real) : -1;
}

const hits = [];

// ---- Rule 1: only image-states.tsx declares the shared cells ---------------
for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file);
  if (rel === HOME) continue;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
    if (OK.test(line) || OK.test(lines[i - 1] ?? "")) return;
    if (HANDROLLED_PENDING.test(line)) {
      hits.push(`${rel}:${i + 1}: hand-rolled arriving tile — import PendingImageTile from ${HOME}`);
    }
  });
}

// ---- Rule 2: a picker row emits pending → thumbs → +N ----------------------
const checked = [];
for (const [rel, component] of PICKERS) {
  const text = readFileSync(path.join(ROOT, rel), "utf8");
  const body = componentBody(text, component);
  if (body === null) {
    hits.push(`${rel}: component ${component}() not found — this guard's PICKERS list is stale`);
    continue;
  }
  if (OK.test(body)) {
    checked.push(`${rel} → ${component}() \x1b[90m(exempt)\x1b[0m`);
    continue;
  }
  const pending = body.indexOf("<PendingImageTile");
  const overflow = body.indexOf("<OverflowTile");
  const thumb = thumbIndex(body);
  // A row with nothing to compare is a guard that did not run. Every picker
  // here renders thumbs and at least one shared cell; if none are visible, the
  // body slice is wrong or the row stopped using the vocabulary — either way
  // this must fail rather than tick.
  const markers = [pending, overflow, thumb].filter((n) => n >= 0).length;
  if (markers < 2) {
    hits.push(
      `${rel}: ${component}() — only ${markers} of <PendingImageTile>/<OverflowTile>/<img> found in the body; nothing to order-check (bad slice, or the row left the shared vocabulary)`,
    );
    continue;
  }
  checked.push(`${rel} → ${component}()  [pending ${pending}, thumb ${thumb}, +N ${overflow}]`);
  if (pending >= 0 && thumb >= 0 && pending > thumb) {
    hits.push(`${rel}: ${component}() emits its thumbs before <PendingImageTile> — arriving cells LEAD a picker row`);
  }
  if (overflow >= 0 && pending >= 0 && overflow < pending) {
    hits.push(`${rel}: ${component}() emits <OverflowTile> before <PendingImageTile> — "+N" holds the terminator seat`);
  }
  if (overflow >= 0 && thumb >= 0 && overflow < thumb) {
    hits.push(`${rel}: ${component}() emits <OverflowTile> before its thumbs — "+N" holds the terminator seat`);
  }
}

// ---- Rule 3: the exempt transcripts still exist and say why ----------------
for (const rel of Object.keys(TRANSCRIPTS)) {
  try {
    statSync(path.join(ROOT, rel));
  } catch {
    hits.push(`${rel}: listed as a transcript row but the file is gone — update this guard`);
  }
}

console.log(
  `image strips — ${checked.length} picker rows, ${Object.keys(TRANSCRIPTS).length} transcript rows exempt\n`,
);
for (const c of checked) console.log(`  \x1b[90m·\x1b[0m ${c}`);
console.log("");
if (hits.length) {
  for (const h of hits) console.log(`  \x1b[31m✗\x1b[0m ${h}`);
  console.log(
    `\n\x1b[31m${hits.length} strip drift\x1b[0m — the arriving tile and the "+N" door are declared once, in ${HOME}; a picker row reads arriving → here → the door.\n`,
  );
  process.exit(1);
}
console.log(
  `\x1b[32m✓ one PendingImageTile / OverflowTile declaration; every picker row reads pending → thumbs → +N\x1b[0m\n`,
);
