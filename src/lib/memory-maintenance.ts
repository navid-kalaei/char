// Concern 6 — the ONE cadence boundary both per-turn memory-write calls fire on.
//
// Before this, the summariser (maybeSummarise, pre-compose) and the entity
// extractor (maybeExtractEntities, post-reply) gated on DIFFERENT boundaries — the
// summariser on its window/budget threshold, the extractor on
// `memoryExtractionEveryNTurns`. So a turn could pay for one, the other, both, or
// neither, and "memory cost per turn" was two independent line items. Co-gating
// routes both through this single predicate, keyed on the extraction pointer
// (`chat.extractedThrough`), so on a non-boundary turn NEITHER runs and on a
// boundary turn both are evaluated together — the prerequisite for the shared
// combined pass (memoryCombinedPass) that does both in one billed call.
//
// Keying on the extraction pointer has a deliberate fallback: when extraction is
// off/paused (the pointer never advances), the boundary stays "due" every turn, so
// the summariser degrades to its prior per-turn-threshold cadence rather than
// being starved. The window is message-count based (history.length), matching the
// extractor's own `total - fromSeq` gate.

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
