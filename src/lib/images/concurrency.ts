// Global (per-process) concurrency cap on image generation —
// image-pipeline-concurrency-and-memory.md §3.1. Each in-flight generation
// holds ~9 MiB (±2×) for up to 90 s and the per-user rate limit does not
// compose into a global bound, so without this the memory profile is
// unbounded: an OOM instead of a clean 503. Sized for the 8 GB prod host
// (2026-08-10 check: cap 16 worst-cases ~290 MiB on a ~300 MiB app baseline);
// raise toward ~32 via env after watching real RSS, not before.
//
// Per-PROCESS: N replicas give N×cap — bounded, which is the point.

import { numEnv } from "@/lib/env-flags";

const DEFAULT_MAX_CONCURRENT = 16;
/** What Retry-After suggests on a busy 503 — one p50 generation (~15 s), so a
 *  retry lands about when a slot frees. */
export const BUSY_RETRY_AFTER_SEC = 15;

let inFlight = 0;

/** Claim a generation slot. Returns the release fn, or null when saturated
 *  (caller answers `busy` 503 — BEFORE taking a wallet reserve). `=0` disables
 *  the cap (escape hatch; unbounded, as before the guard). */
export function acquireImageSlot(): (() => void) | null {
  const cap = numEnv(process.env.CHAR_IMAGE_MAX_CONCURRENT, DEFAULT_MAX_CONCURRENT);
  if (cap <= 0) return () => {};
  if (inFlight >= cap) return null;
  inFlight += 1;
  let released = false;
  return () => {
    // Idempotent: a double release must never free a slot twice.
    if (released) return;
    released = true;
    inFlight = Math.max(0, inFlight - 1);
  };
}

/** Test/observability seam. */
export function imageSlotsInFlight(): number {
  return inFlight;
}
