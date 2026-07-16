// Pure unit tests for the summariser PERSONA seam (audit item #5). The summariser
// persona used to be a hardcoded literal in summariseSlice; it now flows through
// the SAME configurable seam as the user turn (settings.summaryPersona →
// SummariseArgs.persona), defaulting to the shipped SUMMARISER_PERSONA. This suite
// proves: (a) the default is BYTE-IDENTICAL to the old literal — so the summariser
// wire + token counts (metering) are unchanged out of the box; (b) an override
// flows through; (c) the seam is actually wired end-to-end (settings → caller →
// summariser). No server, no DB, no live model call.
//
//   node scripts/summariser-persona-tests.ts
//
// Metering note: summariseSlice counts tokens over the built promptMessages, whose
// system content is resolveSummaryPersona(args.persona). A byte-identical default
// means identical counts; the broader summariser metering path stays green in
// test:billing (billing-fake-inference / wallet) and memory-tests R.4.

import { readFileSync } from "node:fs";
import { resolveSummaryPersona } from "../src/lib/memory/summariser.ts";
import { SUMMARISER_PERSONA } from "../src/lib/prompts/memory.ts";
import { AppSettingsSchema, DEFAULT_SETTINGS } from "../src/lib/settings/settings-schema.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("SUMMARISER PERSONA SEAM (item #5)");

// The default is byte-identical to the old hardcoded literal (independent copy).
const GOLDEN_PERSONA =
  "You are a faithful continuity editor. Compress past roleplay events into a concise, third-person summary that preserves key facts, relationships, locations, and unresolved threads.";
check("SUMMARISER_PERSONA byte-identical to the old literal", SUMMARISER_PERSONA === GOLDEN_PERSONA);

// resolveSummaryPersona: the pure seam summariseSlice uses.
check("resolveSummaryPersona() → default (byte-identical, metering unchanged)", resolveSummaryPersona() === GOLDEN_PERSONA);
check("resolveSummaryPersona(undefined) → default", resolveSummaryPersona(undefined) === GOLDEN_PERSONA);
check("resolveSummaryPersona(custom) → override flows through", resolveSummaryPersona("Be terse.") === "Be terse.");
check("resolveSummaryPersona(blank) → falls back to default (never empty system msg)", resolveSummaryPersona("   ") === GOLDEN_PERSONA);
check("resolveSummaryPersona trims a custom value", resolveSummaryPersona("  keep facts  ") === "keep facts");

// The settings seam: same shape as summaryPrompt (the user turn) — a defaulted
// AppSettings field, overridable through the (guarded) settings write path.
check("AppSettings default summaryPersona === SUMMARISER_PERSONA", DEFAULT_SETTINGS.summaryPersona === SUMMARISER_PERSONA);
const overridden = AppSettingsSchema.parse({ summaryPersona: "Custom summariser persona." });
check("AppSettingsSchema round-trips a summaryPersona override", overridden.summaryPersona === "Custom summariser persona.");
check("summaryPrompt (user turn) default unchanged too", typeof DEFAULT_SETTINGS.summaryPrompt === "string" && DEFAULT_SETTINGS.summaryPrompt.includes("bullet points"));

// Source guards: the seam must actually be wired (settings → caller → summariser).
const summariserSrc = readFileSync(new URL("../src/lib/memory/summariser.ts", import.meta.url), "utf8");
check("summariseSlice uses resolveSummaryPersona(args.persona)", summariserSrc.includes("resolveSummaryPersona(args.persona)"));
check("summariser no longer inlines the old persona literal", !summariserSrc.includes("You are a faithful continuity editor. Compress past roleplay"));
const callerSrc = readFileSync(new URL("../src/lib/memory/chat-summarisation.ts", import.meta.url), "utf8");
check("chat-summarisation passes settings.summaryPersona into the summariser", callerSrc.includes("persona: settings.summaryPersona"));

console.log(
  `\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`
);
process.exit(fail === 0 ? 0 : 1);
