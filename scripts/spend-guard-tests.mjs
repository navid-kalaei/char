// Static guard test: NO HIDDEN SPEND — every module that can call a paid AI
// provider must either meter/record that spend or be explicitly allowlisted
// with a reason (the ai-spend-tracking.md invariant, enforced instead of
// remembered).
//
//   npm run test:spend-guard   (also part of test:guards)
//
// How it works (mirrors route-guard: reads files, no server needed): any file
// under src/ that references one of the provider-calling SEAMS must also
// reference one of the sanctioned METERING entry points, or appear in the
// ALLOWLIST below with a one-line reason. A new AI feature that burns money
// without leaving a usage/ledger trace fails here instead of shipping as an
// invisible line item on the provider invoice.
//
// Background: docs/operations/ai-spend-tracking.md ("Invariants to keep").

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const SRC_DIR = "src";

// The provider-calling seams — referencing one of these means the file can
// spend real money. Definition modules (where the seam itself lives) are
// excluded below.
const SEAMS = [
  "nonStreamNativeGenerate",
  "streamNativeGenerate",
  "structuredGenerateWithModel",
  // The provider-agnostic image seam. `providers/*` modules are NOT listed:
  // they are unreachable except through it, which PROVIDER_DIR below enforces.
  "renderImage",
];

// Files that DEFINE the seams (or re-export them) — not spend sites.
const DEFINITION_FILES = new Set([
  "src/lib/inference/index.ts",
  "src/lib/inference/provider.ts",
  "src/lib/inference/chat-inference.ts", // wraps the seam for the chat route (metered there — see ALLOWLIST rationale)
  "src/lib/images/render.ts",
]);

// ── The image seam is a CHOKE POINT, not a suggestion ────────────────────────
// `render.ts` owns the 90 s wall clock, the CHAR_FAKE_IMAGE seam (no network, no
// spend in tests) and the provider switch. A module that imported a provider
// directly would bypass all three — which is exactly the state this replaced:
// generate.ts called novitaRender by name and the promised dispatcher did not
// exist. One importer, enforced, or the seam rots back into a comment.
// Files UNDER providers/ are exempt: `providers/dispatch.ts` IS the switch (and
// the fake seam), `providers/contract.ts` the shared types — render.ts is their
// only importer in src/. scripts/ is outside this walk on purpose: the eval
// harness (scripts/evals/images.ts) calls dispatchRender directly to spend
// real money, behind its own $10 meter and --dry-run seam.
const PROVIDER_DIR = "src/lib/images/providers/";
const PROVIDER_IMPORTER = "src/lib/images/render.ts";

// Sanctioned metering/recording references — at least one must appear in a
// spend site. (recordInternalTaskUsage wraps recordUsage; settle*/debit are
// the wallet paths whose ledger rows carry the spend.)
const METERING = [
  "recordUsage",
  "recordInternalTaskUsage",
  "settleMeteredTurn",
  "settleTurn",
  "debitWallet",
];

// Deliberately unmetered spend sites — each entry is a decision with a reason.
// Adding to this list should be as rare and reviewed as PUBLIC_ALLOWLIST in
// route-guard-tests.
const ALLOWLIST = new Map([
  [
    "src/lib/images/generate.ts",
    "the image flow's reserve gate; every render it dispatches settles or releases through deliver.ts (deliverRenderedImage / recordRenderFailure), shared with the render-task sweeper",
  ],
  [
    "src/app/api/connection/test/route.ts",
    "BYOK connection probe — user-triggered test on the user's own key (their money); one tiny call",
  ],
  [
    "src/lib/billing/char-health.ts",
    "admin health probe — platform-paid, admin-triggered, bounded tiny pings (ai-spend-tracking.md row 10)",
  ],
  [
    "src/lib/memory/summariser.ts",
    "prompt-builder + call half; the debit + usage row live in memory/chat-summarisation.ts (kind=summary)",
  ],
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

let pass = 0;
let fail = 0;
const failures = [];

// Nothing but the seam may reach an image provider module.
const providerImports = [];
for (const file of walk(SRC_DIR)) {
  const norm = file.split(path.sep).join("/");
  if (norm === PROVIDER_IMPORTER || norm.startsWith(PROVIDER_DIR)) continue;
  if (/from\s+["']@\/lib\/images\/providers\//.test(readFileSync(file, "utf8"))) {
    providerImports.push(norm);
  }
}
if (providerImports.length === 0) {
  pass++;
} else {
  fail++;
  for (const f of providerImports) {
    failures.push(`${f} (imports an image provider directly — go through renderImage in ${PROVIDER_IMPORTER})`);
  }
}

for (const file of walk(SRC_DIR)) {
  const norm = file.split(path.sep).join("/");
  if (DEFINITION_FILES.has(norm)) continue;
  const text = readFileSync(file, "utf8");
  if (!SEAMS.some((s) => text.includes(s))) continue;
  if (ALLOWLIST.has(norm)) {
    pass++;
    continue;
  }
  if (METERING.some((m) => text.includes(m))) {
    pass++;
    continue;
  }
  fail++;
  failures.push(norm);
}

// The allowlist must not go stale: every entry must still reference a seam.
for (const [entry] of ALLOWLIST) {
  let text = "";
  try {
    text = readFileSync(entry, "utf8");
  } catch {
    fail++;
    failures.push(`${entry} (allowlisted but file is gone — remove the entry)`);
    continue;
  }
  if (!SEAMS.some((s) => text.includes(s))) {
    fail++;
    failures.push(`${entry} (allowlisted but no longer references a seam — remove the entry)`);
  }
}

if (failures.length) {
  console.error(`\n✗ spend-guard: ${failures.length} problem(s):\n`);
  for (const f of failures) {
    console.error(`  ✗ ${f}`);
  }
  console.error(
    `\nA file referencing ${SEAMS.join("/")} spends provider money. Either record the spend (${METERING.join(
      "/"
    )}) or add an ALLOWLIST entry with a reason. See docs/operations/ai-spend-tracking.md.\n`
  );
}
console.log(`spend-guard: ${pass} spend site(s) metered/allowlisted, ${fail} failing`);
process.exit(fail === 0 ? 0 : 1);
