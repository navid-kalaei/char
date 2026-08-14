// Per-process cap on concurrent chat turns — the chat twin of
// images/concurrency.ts, and the same argument.
//
// /api/chat already has a per-user rate limit (chat-rate-limit.ts, 30/min) and a
// wallet reserve. Neither bounds CONCURRENCY: the reserve caps what a burst
// COSTS, the limiter caps how OFTEN one account may START a turn, and a turn
// holds its composed prompt, the assembled reply and an open upstream stream for
// as long as the model streams — tens of seconds. Enough simultaneous turns and
// the 8 GB prod host OOMs, taking every other request with it, instead of
// answering a clean 503 + Retry-After to the ones it cannot seat.
//
// Sizing: 64. A turn is serial per user (the UI blocks until the reply lands),
// so 64 means 64 people mid-generation on ONE process — generous enough that
// ordinary traffic never sees it, tight enough to bound an abusive burst.
// Unlike the image cap's 16 this number is NOT backed by a measured per-turn
// footprint; lower it once real RSS under load is known.
//
// Per-PROCESS: N replicas give N×cap.

import { numEnv } from "@/lib/env-flags";
import { makeSlotPool } from "@/lib/slot-pool";

const DEFAULT_MAX_CONCURRENT = 64;

/** What Retry-After suggests on a busy 503 — about one p50 turn, so a retry
 *  lands roughly when a slot frees. */
export const CHAT_BUSY_RETRY_AFTER_SEC = 10;

const pool = makeSlotPool(() =>
  numEnv(process.env.CHAR_CHAT_MAX_CONCURRENT, DEFAULT_MAX_CONCURRENT)
);

/** Claim a turn slot. Returns the release fn, or null when saturated (the route
 *  answers a `busy` 503 — BEFORE any wallet reserve, so a refused turn never
 *  leaves a hold behind). `=0` disables the cap (unbounded, as before it). */
export function acquireChatSlot(): (() => void) | null {
  return pool.acquire();
}

/** Test/observability seam. */
export function chatSlotsInFlight(): number {
  return pool.inFlight();
}
