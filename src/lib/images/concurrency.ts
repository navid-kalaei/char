// Global (per-process) concurrency cap on image generation —
// image-pipeline-concurrency-and-memory.md §3.1. Each in-flight generation
// holds ~9 MiB (±2×) for up to 90 s and the per-user rate limit does not
// compose into a global bound, so without this the memory profile is
// unbounded: an OOM instead of a clean 503. Sized for the 8 GB prod host
// (2026-08-10 check: cap 16 worst-cases ~290 MiB on a ~300 MiB app baseline);
// raise toward ~32 via env after watching real RSS, not before.
//
// Per-PROCESS: N replicas give N×cap — bounded, which is the point.
// ponytail: that N×cap is the ceiling — before a second replica, divide the
// env knob by the replica count (or move the counter behind a DB advisory
// lock); the same note sits on the creator's `portraitGate`.
//
// The counter itself lives in `@/lib/slot-pool` (shared with chat inference);
// this file is the image pipeline's cap + its knob.

import { numEnv } from "@/lib/env-flags";
import { makeSlotPool } from "@/lib/slot-pool";

const DEFAULT_MAX_CONCURRENT = 16;
/** What Retry-After suggests on a busy 503 — one p50 generation (~15 s), so a
 *  retry lands about when a slot frees. */
export const BUSY_RETRY_AFTER_SEC = 15;

const pool = makeSlotPool(() =>
  numEnv(process.env.CHAR_IMAGE_MAX_CONCURRENT, DEFAULT_MAX_CONCURRENT)
);

/** Claim a generation slot. Returns the release fn, or null when saturated
 *  (caller answers `busy` 503 — BEFORE taking a wallet reserve). `=0` disables
 *  the cap (escape hatch; unbounded, as before the guard). */
export function acquireImageSlot(): (() => void) | null {
  return pool.acquire();
}

/** Test/observability seam. */
export function imageSlotsInFlight(): number {
  return pool.inFlight();
}
