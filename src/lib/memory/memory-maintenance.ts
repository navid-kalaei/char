// Concern 6 — the shared gates BOTH per-turn memory-write calls agree on.
//
// Before this, the summariser (maybeSummarise, pre-compose) and the entity
// extractor (maybeExtractEntities, post-reply) gated on DIFFERENT boundaries — the
// summariser on its window/budget threshold, the extractor on
// `memoryExtractionEveryNTurns`. So a turn could pay for one, the other, both, or
// neither, and "memory cost per turn" was two independent line items. Co-gating
// routes both through `isMemoryMaintenanceTurn`, keyed on the extraction pointer
// (`chat.extractedThrough`), so on a non-boundary turn NEITHER runs and on a
// boundary turn both are evaluated together — the prerequisite for the shared
// combined pass (memoryCombinedPass) that does both in one billed call.
//
// Keying on the extraction pointer has a deliberate fallback: when extraction is
// off/paused (the pointer never advances), the boundary stays "due" every turn, so
// the summariser degrades to its prior per-turn-threshold cadence rather than
// being starved. The window is message-count based (history.length), matching the
// extractor's own `total - fromSeq` gate.
//
// This module is deliberately PURE (no db/service imports) so both the route and
// the extractor — and DB-free unit tests — can call the same predicates.

import type { AppSettings } from "@/lib/settings/settings-schema";

/**
 * Circuit-breaker threshold (memory-extraction Concern 7): after this many
 * CONSECUTIVE extractor failures on a chat (refusal / truncation / drift / hard
 * error), the per-turn auto-extraction pass stops running for that chat until a
 * success or a pointer rewind (edit/truncate) clears the streak. Lives in this
 * leaf module (re-exported by chat-memory-entities for its existing callers) so
 * the pause predicate below can be shared without an import cycle.
 */
export const EXTRACTION_FAILURE_BREAKER = 3;

/**
 * Is this a memory-maintenance boundary? True once at least `everyN` new messages
 * have accrued since the last committed maintenance pointer (`fromSeq`). Pure +
 * synchronous; the single source of truth the summariser and extractor both call
 * so their cadence can never drift apart again.
 */
export function isMemoryMaintenanceTurn(fromSeq: number, total: number, everyN: number): boolean {
  const n = Math.max(1, Math.floor(everyN || 1));
  return total - fromSeq >= n;
}

/**
 * Has this chat's extractor tripped the circuit-breaker (Concern 7)? The ONE
 * expression — the extractor's own auto-pass guard and the combined-pass gate
 * below both call it, so a paused chat can never mean "paused for one, running
 * for the other".
 */
export function extractionPaused(
  extractionFailures: number,
  settings: Pick<AppSettings, "extractionFailureBreaker">
): boolean {
  return extractionFailures >= (settings.extractionFailureBreaker ?? EXTRACTION_FAILURE_BREAKER);
}

export interface CombinedGateInputs {
  settings: Pick<
    AppSettings,
    "memoryCombinedPass" | "memoryEnabled" | "summaryEnabled" | "extractionFailureBreaker"
  >;
  /** `chat.extractionFailures` — the consecutive-failure streak (Concern 7). */
  extractionFailures: number;
  /** Whether a per-turn ContextBudget exists: the combined write derives its
   *  verbatim-tail boundary (budgetKeepFrom) from it, so without one it CANNOT
   *  write a summary — and therefore must not be allowed to own it. */
  hasBudget: boolean;
  /** Previews never write or bill. */
  dryRun: boolean;
  /** A manual "update memory now" pass bypasses the breaker (as the extractor
   *  does), so it still owns the summary on a paused chat. */
  manual?: boolean;
}

/**
 * **THE shared gate (Concern 6).** Does the post-reply extraction pass own the
 * rolling summary this turn — i.e. may the route SKIP the standalone pre-compose
 * summariser?
 *
 * The invariant this exists to enforce: **the skip and the write share one gate.**
 * `src/app/api/chat/route.ts` calls it to decide whether to skip `maybeSummarise`,
 * and `maybeExtractEntities` calls it — with the same settings, the same chat and
 * the same budget — to decide whether to ask for, and persist, a summary. When the
 * two disagreed, the route skipped the summariser while the extractor declined to
 * write one, and the chat silently ended up with NO summary at all.
 *
 * Every condition here is one the WRITE genuinely needs. Anything the gate cannot
 * predict (the model refusing, truncating, or returning an empty summary) is
 * handled the other way round — by failing SAFE: the extractor falls back to the
 * standalone summariser rather than leave the turn with no summary (see
 * `ensureSummary` in entity-extraction.ts).
 */
export function combinedOwnsSummary(i: CombinedGateInputs): boolean {
  const { settings } = i;
  if (settings.memoryCombinedPass !== true) return false;
  // The combined summary rides on the EXTRACTION call: no extraction (disabled,
  // preview, or breaker-paused) → no call → nothing to carry the summary.
  if (!settings.memoryEnabled || !settings.summaryEnabled) return false;
  if (i.dryRun) return false;
  if (!i.hasBudget) return false;
  if (!i.manual && extractionPaused(i.extractionFailures, settings)) return false;
  return true;
}
