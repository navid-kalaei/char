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
import { noteProviderRender } from "@/lib/images/failure-watch";
import type { ImageBackend } from "@/lib/images/image-catalog";
import { novitaRender } from "@/lib/images/providers/novita";
import {
  RenderPendingError,
  runpodCancel,
  runpodPoll,
  runpodRender,
  type RenderTaskHooks,
  type RunpodPollResult,
} from "@/lib/images/providers/runpod";
import { assertNever } from "@/lib/utils";

export { RenderPendingError, type RenderTaskHooks };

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
/** Prompt marker that makes the FAKE provider go PENDING (durable-task path
 *  testing): it reports a fake job id through the task hooks, then throws
 *  RenderPendingError exactly like a real provider at its deadline. The fake
 *  poll (`pollRenderTask`) then completes it — or fails it when the marker is
 *  followed by `_FAIL`. Only meaningful with hooks; without them it renders. */
export const FAKE_IMAGE_PENDING_MARKER = "FAKE_IMAGE_PENDING";
const FAKE_TASK_PREFIX = "fake-task-";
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
 *
 * `hooks` opts a caller into the durable-task path: the provider reports its
 * job id the moment it has one, and a missed deadline surfaces as
 * RenderPendingError (the job keeps running; the reclaim sweeper delivers it)
 * instead of a cancel + timeout. Only providers with durable job ids honour it.
 *
 * Every outcome — fake path included, so tests can trip it at zero spend — feeds
 * the per-provider breaker (failure-watch.ts): a pending result is a failure to
 * the breaker (the provider missed its deadline) even though it is not one to
 * the user.
 */
export async function renderImage(
  backend: ImageBackend,
  apiKey: string,
  r: ImageRenderRequest,
  timeoutMs: number = GENERATION_TIMEOUT_MS,
  hooks?: RenderTaskHooks,
): Promise<Uint8Array> {
  try {
    const bytes = await dispatch(backend, apiKey, r, timeoutMs, hooks);
    noteProviderRender(backend.provider, "ok");
    return bytes;
  } catch (err) {
    noteProviderRender(backend.provider, "failed");
    throw err;
  }
}

async function dispatch(
  backend: ImageBackend,
  apiKey: string,
  r: ImageRenderRequest,
  timeoutMs: number,
  hooks: RenderTaskHooks | undefined,
): Promise<Uint8Array> {
  if (isFakeImageEnabled()) {
    // Load-test knobs (concurrency-and-memory.md §5): the default 1×1 fake is
    // exactly why the memory profile never showed in test:images. BYTES pads the
    // payload to a realistic size; DELAY holds the request (and its §3.1 slot)
    // open like a real render does. Both 0/absent = classic tiny+instant.
    const delayMs = numEnv(process.env.CHAR_FAKE_IMAGE_DELAY_MS, 0);
    if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
    if (hooks && r.prompt.includes(FAKE_IMAGE_PENDING_MARKER)) {
      const taskId = `${FAKE_TASK_PREFIX}${r.prompt.includes(`${FAKE_IMAGE_PENDING_MARKER}_FAIL`) ? "fail-" : ""}${randomUUID()}`;
      await hooks.onSubmitted(taskId);
      throw new RenderPendingError(taskId);
    }
    return fakeRender(r);
  }

  if (!apiKey) throw new Error("image provider credential is not configured");
  const deadline = Date.now() + timeoutMs;

  switch (backend.provider) {
    case "novita":
      return novitaRender(apiKey, r, deadline);
    case "runpod":
      return runpodRender(apiKey, backend, r, deadline, hooks);
    default:
      return assertNever(backend);
  }
}

/** One status read of a durable task — the reclaim sweeper's poll. Bytes on
 *  completion ride the same path as an in-request render. */
export async function pollRenderTask(
  backend: ImageBackend,
  apiKey: string,
  taskId: string,
): Promise<RunpodPollResult> {
  if (isFakeImageEnabled() && taskId.startsWith(FAKE_TASK_PREFIX)) {
    return taskId.startsWith(`${FAKE_TASK_PREFIX}fail-`)
      ? { state: "failed", reason: "fake task failed (FAKE_IMAGE_PENDING_FAIL)" }
      : { state: "completed", bytes: fakeRender({ ...FAKE_POLL_REQUEST, prompt: taskId }) };
  }
  switch (backend.provider) {
    case "novita":
      throw new Error("Novita has no durable task API");
    case "runpod":
      return runpodPoll(apiKey, backend, taskId);
    default:
      return assertNever(backend);
  }
}

/** Stop a durable task nobody will deliver (expired / abandoned). */
export async function cancelRenderTask(backend: ImageBackend, apiKey: string, taskId: string): Promise<void> {
  if (isFakeImageEnabled() && taskId.startsWith(FAKE_TASK_PREFIX)) return;
  switch (backend.provider) {
    case "novita":
      return;
    case "runpod":
      return runpodCancel(apiKey, backend, taskId);
    default:
      return assertNever(backend);
  }
}

/** The fake poll only needs a prompt to derive unique bytes from. */
const FAKE_POLL_REQUEST: ImageRenderRequest = {
  checkpoint: "fake",
  prompt: "",
  negative: "",
  width: 1,
  height: 1,
  steps: 1,
  guidance: 1,
  sampler: "fake",
  seed: -1,
};
