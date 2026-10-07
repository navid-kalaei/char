// Static guard: a link-styled button is `<Link className={buttonVariants(…)}>`,
// never `<Link><Button>…</Button></Link>`. The nested form is two controls for
// a screen reader and invalid HTML (interactive content inside <a>); 54 sites
// had it by 2026-10-06 (mobile-native session 5 leftover). `buttonVariants`
// (`components/ui/button.tsx`) gives the anchor the exact button look.
//
//   npm run test:link-button
//
// ponytail: a multi-line regex over every .tsx — `<Link …>` whose next tag is
// `<Button`. A genuine exception uses `// link-button-ok: <reason>` on the
// line above the <Link>.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const NESTED = /<Link\b[^>]*>\s*<Button\b/g;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".tsx") && !full.endsWith(".test.tsx")) out.push(full);
  }
  return out;
}

const hits = [];
const files = walk(SRC);
for (const file of files) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(NESTED)) {
    const line = src.slice(0, m.index).split("\n").length;
    const prev = src.split("\n")[line - 2] ?? "";
    if (/link-button-ok/.test(prev)) continue;
    hits.push(`${path.relative(ROOT, file)}:${line}`);
  }
}

console.log(`Link-wrapped buttons — scanning ${files.length} .tsx files\n`);
if (hits.length) {
  for (const h of hits) console.log(`  \x1b[31m✗\x1b[0m ${h}`);
  console.log(
    `\n\x1b[31m${hits.length} <Link> wrapping a <Button>\x1b[0m — use <Link className={buttonVariants({ variant, size })}> instead (nested interactive content).\n`,
  );
  process.exit(1);
}
console.log("\x1b[32m✓ no <Link> wraps a <Button>\x1b[0m\n");
