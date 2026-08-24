// The image-render SEAM — the ONE thing `generate.ts` calls, and the only module
// allowed to know which provider is behind it.
//
// Everything here is provider-INDEPENDENT on purpose. `providers/*` holds one
// wire protocol each and nothing else, so adding a provider is additive:
//
//   1. add the id to `imageBackendSchema.provider` (image-catalog.ts),
//   2. `tsc` now FAILS at the switch below (assertNever, fragility rule 1),
//   3. write `providers/<id>.ts`, add the case, add catalog rows.
//
// `generate.ts` is never edited. That exhaustiveness error is the whole
// enforcement — a comment promising a dispatcher is what we had before, and the
// dispatcher did not exist.
//
// Two things live HERE rather than in a provider because they are contract, not
// protocol, and a second provider must not be able to opt out of either:
//
//   • the 90 s wall clock, computed once and handed down as a deadline;
//   • the CHAR_FAKE_IMAGE seam, which fakes "an image provider" — not Novita.
//     It short-circuits BEFORE dispatch, so a new provider inherits it. It is
//     also a SPEND guard (scripts/spend-guard-tests.mjs): a provider reachable
//     around it would burn real money in every test run.
//
// ── CHAR_FAKE_IMAGE (dev/test seam) ──────────────────────────────────────────
// Fakes ONLY the provider's HTTP calls: returns unique valid PNG bytes with zero
// network + zero spend, so metering, hashing, R2 storage, the screen, and the
// ledger all run as REAL production code. Triple-contained exactly like
// CHAR_FAKE_INFERENCE:
//   1. isFakeImageEnabled() requires NODE_ENV !== "production" AND the flag.
//   2. Default off — absent flag means the real provider.
//   3. scripts/check-env.mjs ERRORS if CHAR_FAKE_IMAGE appears in a prod env file.
// A "FAKE_IMAGE_FAIL" marker in the prompt makes the fake THROW like a provider
// outage, so one booted test server can exercise the refund path per-request.

import { randomUUID } from "crypto";
import { numEnv, truthyEnv } from "@/lib/env-flags";
import type { ImageProvider } from "@/lib/images/image-catalog";
import { novitaRender } from "@/lib/images/providers/novita";
import { assertNever } from "@/lib/utils";

/** Hard wall-clock budget for a render, whatever the provider does internally
 *  (spec §5: 90 s). Far inside RESERVE_TTL_MIN (10 min, billing/timing.ts), so
 *  the wallet sweep can never race an in-flight generation. */
export const GENERATION_TIMEOUT_MS = 90_000;

/** Fixed img2img denoising strength (0–1; 1 ≈ ignore the init image). One
 *  constant, not a per-model catalog knob — recorded in the generated_image
 *  params for provenance. 0.65 keeps composition/subject while allowing the
 *  asked-for change. It rides ON the request rather than being read by a
 *  provider, so the number a provider sends is the number the row records. */
export const IMG2IMG_STRENGTH = 0.65;

/** One render, in the vocabulary every SDXL host speaks. Deliberately not
 *  Novita-shaped: a provider translates this into its own wire body. */
export interface ImageRenderRequest {
  checkpoint: string;
  prompt: string;
  negative: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  sampler: string;
  /** -1 = provider-random. */
  seed: number;
  /** Present → img2img: the reference image rides as base64 at `strength`
   *  denoising. Absent → txt2img. */
  init?: { imageBase64: string; strength: number };
}

/** What every `providers/*` module exports. `deadline` is an epoch-ms wall clock
 *  the SEAM owns — a provider may finish early, never late. */
export type ProviderRender = (
  apiKey: string,
  r: ImageRenderRequest,
  deadline: number,
) => Promise<Uint8Array>;

export function isFakeImageEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && truthyEnv(process.env.CHAR_FAKE_IMAGE);
}

/** Prompt marker that makes the FAKE provider fail (refund-path testing). */
export const FAKE_IMAGE_FAIL_MARKER = "FAKE_IMAGE_FAIL";
/** Prompt marker that makes the FAKE provider time out ONCE per distinct
 *  prompt (retry-on-timeout testing): the first render throws a
 *  TimeoutError-shaped error, the same prompt then renders normally. */
export const FAKE_IMAGE_TIMEOUT_ONCE_MARKER = "FAKE_IMAGE_TIMEOUT_ONCE";
const fakeTimedOut = new Set<string>();

// A minimal valid 1x1 PNG; unique trailing bytes per call so every fake
// generation gets a distinct content hash (hash = the R2 key + provenance id —
// a fixed fake would alias every test image onto one blob).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function fakeRender(r: ImageRenderRequest): Uint8Array {
  console.warn("⚠ FAKE IMAGE PROVIDER ACTIVE — no real provider call, unique synthetic PNG bytes.");
  if (r.prompt.includes(FAKE_IMAGE_FAIL_MARKER)) {
    throw new Error("fake image provider failure (FAKE_IMAGE_FAIL)");
  }
  if (r.prompt.includes(FAKE_IMAGE_TIMEOUT_ONCE_MARKER) && !fakeTimedOut.has(r.prompt)) {
    fakeTimedOut.add(r.prompt);
    const err = new Error("fake image provider timeout (FAKE_IMAGE_TIMEOUT_ONCE)");
    err.name = "TimeoutError";
    throw err;
  }
  const targetBytes = numEnv(process.env.CHAR_FAKE_IMAGE_BYTES, 0);
  const unique = Buffer.concat([PNG_1X1, Buffer.from(`char-fake-${randomUUID()}`)]);
  if (targetBytes <= unique.length) return unique;
  return Buffer.concat([unique, Buffer.alloc(targetBytes - unique.length, 0x42)]);
}

/**
 * Generate one image (txt2img, or img2img when `r.init` is set); resolves to the
 * PNG bytes or throws (provider failure / timeout / missing key). The caller owns
 * refund + error classification.
 */
export async function renderImage(
  provider: ImageProvider,
  apiKey: string,
  r: ImageRenderRequest,
  timeoutMs: number = GENERATION_TIMEOUT_MS,
): Promise<Uint8Array> {
  if (isFakeImageEnabled()) {
    // Load-test knobs (concurrency-and-memory.md §5): the default 1×1 fake is
    // exactly why the memory profile never showed in test:images. BYTES pads the
    // payload to a realistic size; DELAY holds the request (and its §3.1 slot)
    // open like a real render does. Both 0/absent = classic tiny+instant.
    const delayMs = numEnv(process.env.CHAR_FAKE_IMAGE_DELAY_MS, 0);
    if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
    return fakeRender(r);
  }

  if (!apiKey) throw new Error("image provider credential is not configured");
  const deadline = Date.now() + timeoutMs;

  switch (provider) {
    case "novita":
      return novitaRender(apiKey, r, deadline);
    default:
      return assertNever(provider);
  }
}
