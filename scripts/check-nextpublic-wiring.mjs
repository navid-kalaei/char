// NEXT_PUBLIC_* are inlined at BUILD time, so every one the app documents must
// be wired Dockerfile ARG + compose build arg — or it is SILENTLY EMPTY in the
// production bundle (this broke real features; the manual verify-grep recipe in
// docs/operations/deployment.md is automated here). Three-way drift check:
//
//   .env.production.example  ↔  Dockerfile ARGs  ↔  docker-compose.prod.yml build args
//
//   npm run check:nextpublic          (also part of ci:local + the CI static job)
//
// Read-only. Exit 1 on any missing wiring, either direction.
import { readFileSync } from "node:fs";

const names = (text, re) => {
  const out = new Set();
  for (const m of text.matchAll(re)) out.add(m[1]);
  return out;
};

// Example file: both active and commented-out (`# NEXT_PUBLIC_X=`) declarations count.
const example = names(
  readFileSync(".env.production.example", "utf8"),
  /^[#\s]*(NEXT_PUBLIC_[A-Z0-9_]+)=/gm
);
const dockerfile = names(readFileSync("Dockerfile", "utf8"), /^ARG (NEXT_PUBLIC_[A-Z0-9_]+)/gm);
const compose = names(
  readFileSync("docker-compose.prod.yml", "utf8"),
  /^\s+(NEXT_PUBLIC_[A-Z0-9_]+):/gm
);

const errors = [];
for (const v of example) {
  if (!dockerfile.has(v)) errors.push(`${v}: in .env.production.example but has NO Dockerfile ARG — silently empty in prod builds`);
  if (!compose.has(v)) errors.push(`${v}: in .env.production.example but NOT passed as a compose build arg — silently empty in prod builds`);
}
// Reverse direction: wired but undocumented = the contract file has drifted.
for (const v of [...dockerfile, ...compose]) {
  if (!example.has(v)) errors.push(`${v}: wired in Dockerfile/compose but MISSING from .env.production.example (the env contract)`);
}

if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
console.log(`✓ NEXT_PUBLIC wiring consistent (${example.size} vars: example ↔ Dockerfile ↔ compose)`);
