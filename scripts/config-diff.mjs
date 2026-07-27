// Keys-only cross-environment config diff (R8/R13): which variable NAMES differ
// between two env files. Values are never printed — and never need decrypting,
// because SOPS dotenv files keep names plaintext (values become ENC[...]).
//
//   npm run config:diff                                  # staging vs production (.enc)
//   npm run config:diff -- .env.staging .env.production  # explicit files
import { readFileSync } from "node:fs";

const a = process.argv[2] ?? ".env.staging.enc";
const b = process.argv[3] ?? ".env.production.enc";

const keys = (p) => {
  const out = new Set();
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=/);
    // sops appends its own metadata keys (sops_*) to dotenv files — not config.
    if (m && !m[1].startsWith("sops_")) out.add(m[1]);
  }
  return out;
};

let ka, kb;
try {
  ka = keys(a);
  kb = keys(b);
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

const onlyA = [...ka].filter((k) => !kb.has(k)).sort();
const onlyB = [...kb].filter((k) => !ka.has(k)).sort();

console.log(`\n${a}: ${ka.size} vars · ${b}: ${kb.size} vars\n`);
if (!onlyA.length && !onlyB.length) {
  console.log("✓ same variable set in both files");
} else {
  if (onlyA.length) console.log(`only in ${a}:\n${onlyA.map((k) => `  ${k}`).join("\n")}`);
  if (onlyB.length) console.log(`only in ${b}:\n${onlyB.map((k) => `  ${k}`).join("\n")}`);
}
