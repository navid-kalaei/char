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
  "novitaRender",
];

// Files that DEFINE the seams (or re-export them) — not spend sites.
const DEFINITION_FILES = new Set([
  "src/lib/inference/index.ts",
  "src/lib/inference/provider.ts",
  "src/lib/inference/chat-inference.ts", // wraps the seam for the chat route (metered there — see ALLOWLIST rationale)
  "src/lib/images/novita.ts",
]);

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
