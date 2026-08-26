// Tailwind v4 silently emits nothing for an unknown utility class — a typo'd
// replacement in the design-token migration (docs/architecture/design-token-mapping.md)
// means silently unstyled UI, with no build error to catch it. This compiles
// a probe page containing every literal replacement class from the mapping
// table's (a)/(b) rows through the real @tailwindcss/postcss + globals.css,
// and asserts each one actually appears in the compiled output.
//
//   npm run check:design-tokens   (also wired into npm run test:guards)
//
// Read-only. Exit 1 if any expected utility failed to compile.
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

const ROOT = process.cwd();
const DOC_PATH = path.join(ROOT, "docs/architecture/design-token-mapping.md");
const GLOBALS_CSS = path.join(ROOT, "src/app/globals.css");

// Every markdown table row in the doc is `| Current | Count | Disp. | Replacement | Proof/note |`.
// For an (a)/(b) row, the Replacement cell holds either a bare class (`` `rounded-md` ``) or a
// token-definition-then-class pair (`` `--text-8: 8px` → `text-8` ``) — the class to test is
// always the LAST backtick-quoted span in that cell.
function parseReplacementClasses(doc) {
  const classes = new Set();
  for (const line of doc.split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").map((c) => c.trim());
    const body = cells.slice(1, -1);
    if (body.length < 4) continue;
    const disp = body[2];
    if (disp !== "(a)" && disp !== "(b)") continue;
    const spans = [...body[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if (spans.length === 0) {
      throw new Error(`(a)/(b) row with no backtick-quoted replacement: ${line}`);
    }
    classes.add(spans[spans.length - 1]);
  }
  return classes;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const classes = [...parseReplacementClasses(readFileSync(DOC_PATH, "utf8"))];
console.log(`Probing ${classes.length} replacement classes from ${path.relative(ROOT, DOC_PATH)}...`);

const tmpDir = mkdtempSync(path.join(tmpdir(), "check-design-tokens-"));
try {
  const probeHtml = path.join(tmpDir, "probe.html");
  const entryCss = path.join(tmpDir, "entry.css");
  writeFileSync(probeHtml, `<div class="${classes.join(" ")}"></div>\n`);
  writeFileSync(
    entryCss,
    `@import "${GLOBALS_CSS}";\n@source "${probeHtml}";\n`
  );

  const result = await postcss([tailwindcss()]).process(readFileSync(entryCss, "utf8"), {
    from: entryCss,
  });
  // Undo Tailwind's selector escaping (`.aspect-1200\/630`, `.w-4\.25`) so a
  // plain substring search finds the literal class text.
  const compiled = result.css.replace(/\\(.)/g, "$1");

  const missing = classes.filter(
    (cls) => !new RegExp(`\\.${escapeRegExp(cls)}(?![\\w-])`).test(compiled)
  );

  if (missing.length) {
    for (const cls of missing) console.error(`✗ missing utility: ${cls}`);
    console.error(
      `\n${missing.length}/${classes.length} expected classes did not compile — check for typos against the mapping table or a missing @theme token in globals.css.`
    );
    process.exit(1);
  }
  console.log(`✓ all ${classes.length} replacement classes compile against the real globals.css`);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
