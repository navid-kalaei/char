// Wall-clock budgets for ONE llm-task generation. Their own module — pure
// numbers, zero imports — because both the executor (which enforces them) and
// the /admin/prompts editor (which warns about the model pin they interact with)
// need the same figures, and a client component can't import the executor.
// Fragility rule 3: one declaration, imported, never re-typed as UI copy.

/**
 * Budget for ONE attempt on a NON-reasoning model. An interactive wand whose
 * largest output cap is ~1k tokens is already a dead UX at a full minute, so a
 * hung upstream aborts here and lets the fallback chain try the next model
 * rather than pinning the request while a wallet reserve is held.
 */
export const TASK_TIMEOUT_BASE_MS = 60_000;

/**
 * Hard ceiling for the WHOLE chain (primary + fallbacks), including the stretch
 * a reasoning model gets. Bounded by RESERVE_TTL_MIN (10 min, billing/timing.ts):
 * the reserve sweep must never race a call that is still in flight.
 */
export const TASK_CHAIN_BUDGET_MS = 150_000;

/** With less than this left, another attempt can only burn the remainder. */
export const MIN_ATTEMPT_MS = 5_000;
