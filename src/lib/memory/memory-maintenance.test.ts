// Concern 6 — the shared memory-maintenance gates.
//
// The bug this pins: the chat route SKIPPED the standalone summariser on one
// condition (the flags) while the combined extraction pass WROTE the summary on a
// stricter one (flags + a budget + a boundary that had actually moved). Any input
// that satisfied the skip but not the write left the chat with NO summary at all —
// summariser skipped, combined summary never persisted, `summarisedThrough` stuck.
//
// So the property under test is not "the gate returns true here": it's that the
// route may only skip when the write is genuinely POSSIBLE. Both halves now call
// combinedOwnsSummary(), and these cases pin every reason it must say no.

import { describe, expect, it } from "vitest";
import {
  EXTRACTION_FAILURE_BREAKER,
  combinedOwnsSummary,
  extractionPaused,
  isMemoryMaintenanceTurn,
} from "@/lib/memory/memory-maintenance";
import { budgetKeepFrom } from "@/lib/memory/chat-summarisation";
import { computeContextBudget, splitElastic } from "@/lib/prompts/context-budget";
import type { ChatMessage } from "@/lib/chat/chats";

const SETTINGS = {
  memoryCombinedPass: true,
  memoryEnabled: true,
  summaryEnabled: true,
  extractionFailureBreaker: EXTRACTION_FAILURE_BREAKER,
};
/** The gate's inputs on a healthy combined-pass turn. */
const OK = { settings: SETTINGS, extractionFailures: 0, hasBudget: true, dryRun: false };

describe("combinedOwnsSummary — the skip and the write share one gate", () => {
  it("owns the summary when the flag is on and the pass can actually run", () => {
    expect(combinedOwnsSummary(OK)).toBe(true);
  });

  it("does not own it with the flag off (the default) — the summariser runs", () => {
    expect(
      combinedOwnsSummary({ ...OK, settings: { ...SETTINGS, memoryCombinedPass: false } })
    ).toBe(false);
  });

  it.each([
    ["summaries disabled", { summaryEnabled: false }],
    ["memory disabled — no extraction call to carry the summary", { memoryEnabled: false }],
  ])("does not own it when %s", (_label, patch) => {
    expect(combinedOwnsSummary({ ...OK, settings: { ...SETTINGS, ...patch } })).toBe(false);
  });

  // The regression itself: the write derives its boundary from the budget
  // (budgetKeepFrom), so with no budget it CANNOT write — the route must therefore
  // not skip on its behalf. This case is what silently lost the summary.
  it("does not own it without a budget — the write needs one, so the skip may not happen", () => {
    expect(combinedOwnsSummary({ ...OK, hasBudget: false })).toBe(false);
  });

  it("does not own it on a dry-run preview (no write, no bill)", () => {
    expect(combinedOwnsSummary({ ...OK, dryRun: true })).toBe(false);
  });

  it("does not own it once the extractor's circuit-breaker has paused the chat", () => {
    // A paused extractor makes no model call at all — so nothing would carry the
    // summary, and the summariser must keep running (its pre-combined behaviour).
    expect(combinedOwnsSummary({ ...OK, extractionFailures: EXTRACTION_FAILURE_BREAKER })).toBe(false);
    expect(combinedOwnsSummary({ ...OK, extractionFailures: EXTRACTION_FAILURE_BREAKER - 1 })).toBe(true);
  });

  it("still owns it on a paused chat for a MANUAL pass (which bypasses the breaker)", () => {
    expect(
      combinedOwnsSummary({ ...OK, extractionFailures: EXTRACTION_FAILURE_BREAKER, manual: true })
    ).toBe(true);
  });

  it("honours an admin-raised breaker threshold", () => {
    const settings = { ...SETTINGS, extractionFailureBreaker: 7 };
    expect(extractionPaused(6, settings)).toBe(false);
    expect(extractionPaused(7, settings)).toBe(true);
    expect(combinedOwnsSummary({ ...OK, settings, extractionFailures: 6 })).toBe(true);
    expect(combinedOwnsSummary({ ...OK, settings, extractionFailures: 7 })).toBe(false);
  });
});

describe("isMemoryMaintenanceTurn — the one cadence boundary", () => {
  it("is due once everyN new messages have accrued since the pointer", () => {
    expect(isMemoryMaintenanceTurn(0, 1, 2)).toBe(false);
    expect(isMemoryMaintenanceTurn(0, 2, 2)).toBe(true);
    expect(isMemoryMaintenanceTurn(10, 11, 1)).toBe(true);
  });

  // Load-bearing for the shared gate: the post-reply extractor sees a LONGER
  // history than the route did (the reply is persisted by then). So "the route
  // says due" must imply "the extractor says due" — otherwise the route could skip
  // the summariser for a pass that then declines to run.
  it("is monotone in total, so route-due implies extractor-due", () => {
    for (let total = 0; total < 12; total++) {
      for (const everyN of [1, 2, 5]) {
        if (isMemoryMaintenanceTurn(3, total, everyN)) {
          expect(isMemoryMaintenanceTurn(3, total + 2, everyN)).toBe(true);
        }
      }
    }
  });
});

// budgetKeepFrom is the boundary BOTH the standalone summariser and the combined
// write use. If the two ever computed it differently, the combined pass would
// swallow (or ignore) turns the summariser wouldn't — so pin its behaviour.
describe("budgetKeepFrom — the verbatim-tail boundary the two paths share", () => {
  const msgs = (n: number, chars = 320): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? "character" : "user",
      content: "x".repeat(chars),
    })) as ChatMessage[];

  // The config the route-level e2e drives (contextWindowOverride 1200, maxTokens
  // 256, unknown model → char/4 estimate). The elastic tiers eat the whole input
  // budget, so historyBudget is 0 and only the 2-message floor stays verbatim.
  const tight = computeContextBudget({
    contextWindow: 1200,
    maxOutput: 1200,
    targetReply: 256,
    reasoningReserveMultiplier: 1,
    exactTokenizer: false,
  });

  it("starves history under a tiny window — so a refresh IS due (keepFrom > 0)", () => {
    expect(splitElastic(tight, 0).history).toBe(0);
    const history = msgs(28);
    const keepFrom = budgetKeepFrom(history, 0, tight, undefined);
    // Everything but the 2-message verbatim floor folds into the summary. A skip
    // that writes nothing here is exactly the silent memory loss.
    expect(keepFrom).toBe(history.length - 2);
    expect(keepFrom).toBeGreaterThan(0);
  });

  it("keeps at least 2 turns verbatim and never summarises the newest ones", () => {
    const history = msgs(28);
    expect(budgetKeepFrom(history, 0, tight, undefined)).toBeLessThanOrEqual(history.length - 2);
  });

  it("is a no-op when the whole history still fits — keepFrom == summarisedThrough", () => {
    const roomy = computeContextBudget({
      contextWindow: 200_000,
      maxOutput: 8000,
      targetReply: 1024,
      reasoningReserveMultiplier: 1,
      exactTokenizer: false,
    });
    const history = msgs(10, 80);
    // Nothing has aged out, so no summary is due — and BOTH paths agree on that:
    // maybeSummarise returns early, and the combined write's `keepFrom >
    // summarisedThrough` guard is false. No skip, no loss.
    expect(budgetKeepFrom(history, 0, roomy, undefined)).toBe(0);
  });

  it("never rewinds below an existing summarisedThrough", () => {
    const history = msgs(28);
    expect(budgetKeepFrom(history, 20, tight, undefined)).toBeGreaterThanOrEqual(20);
  });
});
