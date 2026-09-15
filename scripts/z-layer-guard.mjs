// Static guard: viewport-level z-index comes from the ONE stacking ladder in
// src/app/globals.css (`z-shell` < `z-overlay` < `z-dialog` < `z-consent`),
// never a bare `z-50` / `z-[60]` re-typed per dialog. It exists because every
// portal dialog was `z-50` while the Discover character overlay was `z-60`, so
// Remix / Report / the reaction sheet rendered UNDER the overlay and could not
// be reached (discover-character-overlay-audit RC2). The fix was one token per
// layer; this keeps the next dialog from bringing the literal back.
//
//   npm run test:z-layers
//
// Scope: every .tsx under src/ that portals to <body> (`createPortal(` or a
// Radix `Primitive.Portal`), plus the route overlay, the consent gate and the
// app shell (app-nav — only its `fixed` lines: the profile menu is `absolute`
// inside the sidebar's own stacking context). A bare z ≥ 50 or any `z-[…]`
// on those lines fails. Intra-dialog `z-10/20/30` on controls INSIDE a
// dialog's own stacking context are fine and not matched.
//
// Also checks the ladder itself: the four `@utility z-*` tokens must exist in
// globals.css in strictly ascending order, so nobody can quietly put the
// overlay above the dialogs again.
//
// ESCAPE HATCH: a scoped `// z-layer-ok: <reason>` comment on the line or the
// line above, same posture as a scoped eslint-disable.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const ALWAYS = [
  "src/components/community/route-modal.tsx",
  "src/components/consent-gate.tsx",
  "src/components/app-nav.tsx",
];
const PORTAL = /createPortal\(|Primitive\.Portal/;
const BARE_Z = /\bz-(?:50|[6-9]\d|\d{3,})\b|z-\[\d+\]/;
const OK = /z-layer-ok/;
const LADDER = ["z-shell", "z-overlay", "z-dialog", "z-consent"];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".tsx") && !full.endsWith(".test.tsx")) out.push(full);
  }
  return out;
}

const hits = [];
const scanned = [];
for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  if (!PORTAL.test(text) && !ALWAYS.includes(rel)) continue;
  scanned.push(rel);
  const shellOnlyFixed = rel.endsWith("app-nav.tsx");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
    if (!BARE_Z.test(line)) return;
    if (shellOnlyFixed && !/\bfixed\b/.test(line)) return;
    if (OK.test(line) || OK.test(lines[i - 1] ?? "")) return;
    hits.push(`${rel}:${i + 1}: ${trimmed.slice(0, 100)}`);
  });
}

// The ladder: present, and ascending.
const css = readFileSync(path.join(SRC, "app/globals.css"), "utf8");
const values = LADDER.map((name) => {
  const m = css.match(new RegExp(`@utility ${name} \\{[^}]*?z-index:\\s*(\\d+)`));
  return m ? Number(m[1]) : null;
});
const ladderProblems = [];
values.forEach((v, i) => {
  if (v === null) ladderProblems.push(`missing @utility ${LADDER[i]} in globals.css`);
  else if (i > 0 && values[i - 1] !== null && v <= values[i - 1])
    ladderProblems.push(`${LADDER[i]} (${v}) must be above ${LADDER[i - 1]} (${values[i - 1]})`);
});

console.log(`z-index layers — scanned ${scanned.length} portal/shell files\n`);
if (hits.length || ladderProblems.length) {
  for (const h of hits) console.log(`  \x1b[31m✗\x1b[0m ${h}`);
  for (const p of ladderProblems) console.log(`  \x1b[31m✗\x1b[0m ${p}`);
  console.log(
    `\n\x1b[31m${hits.length + ladderProblems.length} z-index drift\x1b[0m — use z-shell / z-overlay / z-dialog / z-consent from globals.css (rule 3 of CLAUDE.md).\n`,
  );
  process.exit(1);
}
console.log(
  `\x1b[32m✓ no bare z-index literals; ladder ${LADDER.map((n, i) => `${n}=${values[i]}`).join(" < ")}\x1b[0m\n`,
);
