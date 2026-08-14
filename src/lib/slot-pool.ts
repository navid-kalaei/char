// One in-process concurrency cap — the mechanism behind every "the box is full,
// answer 503 instead of OOMing" guard in the app (images §3.1, chat inference).
//
// Extracted rather than copied: a second hand-rolled counter is exactly the
// drift fragility rule 3 exists to stop. The load-bearing semantics — release is
// IDEMPOTENT, and `cap <= 0` disables the guard entirely — are only guaranteed
// identical across pipelines if there is one implementation of them.
//
// Per-PROCESS, always: N replicas give N×cap. Bounded, which is the point.

export interface SlotPool {
  /** Claim a slot. Returns the release fn, or null when saturated (the caller
   *  answers a busy 503 — BEFORE taking any wallet reserve). */
  acquire(): (() => void) | null;
  /** Test/observability gauge. */
  inFlight(): number;
}

/**
 * `cap` is read on EVERY acquire, not captured — so an env change (a test, a
 * live knob) takes effect without a restart, and a `<= 0` cap is the documented
 * escape hatch: unbounded, exactly as before the guard existed.
 */
export function makeSlotPool(cap: () => number): SlotPool {
  let inFlight = 0;
  return {
    acquire() {
      const limit = cap();
      if (limit <= 0) return () => {};
      if (inFlight >= limit) return null;
      inFlight += 1;
      let released = false;
      return () => {
        // Idempotent: a double release must never free someone else's slot.
        if (released) return;
        released = true;
        inFlight = Math.max(0, inFlight - 1);
      };
    },
    inFlight: () => inFlight,
  };
}
