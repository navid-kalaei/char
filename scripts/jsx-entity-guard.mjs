// Static guard: NO named HTML entities in JSX text. It exists because a real
// bug shipped twice — Next/SWC's JSX-text handling drops the LEADING whitespace
// of any text node that contains a named entity, so
//   `{name} in the Studio&rsquo;s browse`  →  "Elara Vossin the Studio's"
//   `</strong> — make their own … &ldquo;remixed from …`  →  "remix it— make"
// and `&hairsp;` had already rendered literally (2026-08-10). The fix is always
// the real character (’ “ ” … — «), and `{">"}` / a bare `&` for the two that
// JSX needs escaped. tsc, eslint and vitest (esbuild) all see nothing wrong —
// only the SWC build does, so this is greppy on purpose.
//
//   npm run test:jsx-entities
//
// ESCAPE HATCH: a scoped `// jsx-entity-ok: <reason>` comment on the line or
// the line above, same posture as a scoped eslint-disable.
//
// ponytail: line-level regex over every .tsx; it also catches an entity inside a
// JS string literal, which is (differently) wrong there too — React never decodes
// it — so that is a hit, not a false positive.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const ENTITY = /&[a-zA-Z]+;/;
const OK = /jsx-entity-ok/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const hits = [];
const files = walk(SRC);
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
    if (!ENTITY.test(line)) return;
    if (OK.test(line) || OK.test(lines[i - 1] ?? "")) return;
    hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${trimmed.slice(0, 100)}`);
  });
}

console.log(`JSX named entities — scanning ${files.length} .tsx files\n`);
if (hits.length) {
  for (const h of hits) console.log(`  \x1b[31m✗\x1b[0m ${h}`);
  console.log(
    `\n\x1b[31m${hits.length} named entit${hits.length === 1 ? "y" : "ies"} in JSX text\x1b[0m — SWC drops the text node's leading whitespace. Use the real character (’ “ ” … — «), {">"} or a bare &.\n`,
  );
  process.exit(1);
}
console.log("\x1b[32m✓ no named HTML entities in JSX text\x1b[0m\n");
