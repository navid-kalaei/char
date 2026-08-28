// Pure unit tests for the summariser PROMPT seams — the persona (audit item #5)
// and the merged length/preserve instruction (audit S2). The summariser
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

// The S2 block below builds a REAL summariser prompt; the fake-inference seam
// stands in for the provider HTTP call, so no network and no DB is touched. It
// must be set before summariser.ts is imported (isFakeInferenceEnabled reads env
// per call, but keep the ordering obvious).
process.env.CHAR_FAKE_INFERENCE = process.env.CHAR_FAKE_INFERENCE ?? "1";

import { readFileSync } from "node:fs";
import type { CharModel } from "../src/lib/billing/char-catalog.ts";
import { resolveSummaryPersona, summariseSlice, summaryAttemptFailed } from "../src/lib/memory/summariser.ts";
import { DEFAULT_SUMMARY_PROMPT } from "../src/lib/prompts/defaults.ts";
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
check("AppSettings default summaryPrompt === DEFAULT_SUMMARY_PROMPT", DEFAULT_SETTINGS.summaryPrompt === DEFAULT_SUMMARY_PROMPT);

// ── S2: ONE length/preserve instruction ─────────────────────────────────────
// The budget-driven rule (built by summariseSlice from the live token cap) is the
// single source for HOW LONG and WHAT TO KEEP. The user-editable template is
// STYLE ONLY, so a user edit cannot contradict the cap — the old default carried a
// second "preserve" list and a fixed 4–8 bullet count that fought it.
console.log("\nS2 — merged length/preserve instruction");
for (const banned of ["Preserve", "bullet points.", "4–8", "{{char}}", "{{user}}"]) {
  check(`default summaryPrompt is style-only (no "${banned}")`, !DEFAULT_SUMMARY_PROMPT.includes(banned));
}

const charModel: CharModel = {
  id: "test-sum",
  name: "Test Sum",
  description: "",
  enabled: true,
  showToUsers: false,
  price: { inputPerMillion: 1, outputPerMillion: 1 },
  backends: [{ credential: "none", model: "test-upstream", priority: 1 }],
};
const built = await summariseSlice({
  userId: "summariser-prompt-tests",
  characterName: "Mara",
  userName: "Alex",
  promptTemplate: DEFAULT_SUMMARY_PROMPT,
  previousSummary: "",
  messages: [{ id: "m0", role: "user", content: "We reached the ford.", at: 0 }],
  connection: DEFAULT_SETTINGS.connection,
  charModel,
  summaryBudgetTokens: 200,
});
const occurrences = (hay: string, needle: string): number => hay.split(needle).length - 1;
check("the built user turn states the token cap once", occurrences(built.promptText, "Compress to at most 200 tokens.") === 1, built.promptText);
check("…and the priority list exactly once (no second, disagreeing list)", occurrences(built.promptText, "Preserve, in priority order:") === 1);
check("…with no competing 'Preserve:' list from the template", !built.promptText.includes("Preserve: "));
check("the style-only template still reaches the model", built.promptText.includes(DEFAULT_SUMMARY_PROMPT));

// The rule is unconditional now: without a budget it states the hard SUMMARY_MAX_TOKENS
// ceiling (which is the provider maxTokens on that path), never nothing at all.
const noBudget = await summariseSlice({
  userId: "summariser-prompt-tests",
  characterName: "Mara",
  userName: "Alex",
  promptTemplate: DEFAULT_SUMMARY_PROMPT,
  previousSummary: "",
  messages: [{ id: "m0", role: "user", content: "We reached the ford.", at: 0 }],
  connection: DEFAULT_SETTINGS.connection,
  charModel,
});
check("no budget → the length rule is still stated (never silently absent)", occurrences(noBudget.promptText, "Preserve, in priority order:") === 1);

// ── S1: the structural refusal predicate the escalation router keys off ─────
console.log("\nS1 — structural refusal detection (no prose keyword-sniffing)");
check("a clean, non-empty completion is not a failure", !summaryAttemptFailed({ text: "- they crossed the ford", finishReason: "stop" }));
check("content_filter is a failure", summaryAttemptFailed({ text: "", finishReason: "content_filter" }));
check("content_filter is a failure even WITH text", summaryAttemptFailed({ text: "I can't help with that.", finishReason: "content_filter" }));
check("an empty completion is a failure (it used to ERASE the running summary)", summaryAttemptFailed({ text: "   ", finishReason: "stop" }));
check(
  "in-character refusal prose on a clean stop is NOT a failure (NSFW RP says 'I can't' legitimately)",
  !summaryAttemptFailed({ text: "Mara refuses; she says she can't go back.", finishReason: "stop" })
);

// Source guards: the seam must actually be wired (settings → caller → summariser).
const summariserSrc = readFileSync(new URL("../src/lib/memory/summariser.ts", import.meta.url), "utf8");
check("summariseSlice uses resolveSummaryPersona(args.persona)", summariserSrc.includes("resolveSummaryPersona(args.persona)"));
check("summariser no longer inlines the old persona literal", !summariserSrc.includes("You are a faithful continuity editor. Compress past roleplay"));
const callerSrc = readFileSync(new URL("../src/lib/memory/chat-summarisation.ts", import.meta.url), "utf8");
check("chat-summarisation passes settings.summaryPersona into the summariser", callerSrc.includes("persona: settings.summaryPersona"));
check("chat-summarisation resolves the catalog summary pin (S1)", callerSrc.includes("resolveSummaryModel()"));
check("…and refuses to commit a failed attempt", callerSrc.includes("if (summaryAttemptFailed(summary)) {"));

console.log(
  `\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`
);
process.exit(fail === 0 ? 0 : 1);
