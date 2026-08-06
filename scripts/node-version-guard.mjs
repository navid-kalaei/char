// Drift guard: the Node major version must be ONE number across the repo.
//
// It had already drifted, silently and for months: .nvmrc said 20, every CI
// workflow pinned 22, and the actual runtime image was 24 — so CI validated the
// app on a Node it never runs on, and the deploy pre-flight ran on whatever the
// host happened to have. Nothing failed, which is exactly the problem.
//
// The single source is .nvmrc. A Dockerfile `FROM` can't read a file, so its
// ARG NODE_VERSION is the one unavoidable duplicate — this asserts they match.
// Workflows must not hardcode at all: they use `node-version-file: .nvmrc`.
//
//   npm run test:node-version      (part of npm run test:guards)
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const fails = [];
const oks = [];

const nvmrc = readFileSync(".nvmrc", "utf8").trim();
if (!/^\d+$/.test(nvmrc)) {
  fails.push(`.nvmrc is "${nvmrc}" — expected a bare major version like "24"`);
}
oks.push(`.nvmrc = ${nvmrc}`);

// ── Dockerfile: ARG NODE_VERSION must equal .nvmrc, and no stage may pin a
// literal (a stray `FROM node:22-…` would silently ignore the ARG).
const dockerfile = readFileSync("Dockerfile", "utf8");
const arg = dockerfile.match(/^ARG NODE_VERSION=(\d+)/m);
if (!arg) {
  fails.push("Dockerfile has no `ARG NODE_VERSION=<major>` — add it and use it in every FROM");
} else if (arg[1] !== nvmrc) {
  fails.push(`Dockerfile ARG NODE_VERSION=${arg[1]} but .nvmrc says ${nvmrc}`);
} else {
  oks.push(`Dockerfile ARG NODE_VERSION = ${arg[1]}`);
}
const literal = [...dockerfile.matchAll(/^FROM node:(\d+)/gm)].map((m) => m[1]);
if (literal.length) {
  fails.push(
    `Dockerfile pins Node literally in ${literal.length} FROM line(s) (node:${literal.join(", node:")}) — use FROM node:\${NODE_VERSION}-… so the version stays single-sourced`,
  );
} else {
  oks.push("Dockerfile FROMs all use ${NODE_VERSION}");
}

// ── package.json engines: the floor must not be BELOW what we actually ship on.
const engines = JSON.parse(readFileSync("package.json", "utf8")).engines?.node ?? "";
const floor = engines.match(/(\d+)/);
if (!floor) {
  fails.push(`package.json engines.node is "${engines}" — expected something like ">=${nvmrc}"`);
} else if (Number(floor[1]) < Number(nvmrc)) {
  fails.push(
    `package.json engines.node is "${engines}" but we build and run on ${nvmrc} — a floor below the shipped runtime advertises support we never test`,
  );
} else {
  oks.push(`package.json engines.node = ${engines}`);
}

// ── Workflows: must read .nvmrc, never hardcode.
const wfDir = ".github/workflows";
for (const f of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) {
  const src = readFileSync(path.join(wfDir, f), "utf8");
  const pinned = [...src.matchAll(/^\s*node-version:\s*(\S+)/gm)].map((m) => m[1]);
  if (pinned.length) {
    fails.push(
      `${wfDir}/${f} hardcodes node-version: ${pinned.join(", ")} — use \`node-version-file: .nvmrc\``,
    );
  }
}
if (!fails.some((m) => m.includes(wfDir))) oks.push("workflows all use node-version-file: .nvmrc");

for (const m of oks) console.log(`  \x1b[32m✓\x1b[0m ${m}`);
for (const m of fails) console.error(`  \x1b[31m✗\x1b[0m ${m}`);
console.log(
  fails.length
    ? `\n\x1b[31m${fails.length} failed\x1b[0m`
    : `\n\x1b[32m${oks.length} passed, 0 failed\x1b[0m`,
);
process.exit(fails.length ? 1 : 0);
