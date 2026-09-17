// The ONE provider switch — and the CHAR_FAKE_IMAGE seam that sits in front of
// it. `render.ts` (the app's seam: wall clock + breaker) and the benchmark
// harness (scripts/evals/images.ts) both call `dispatchRender`, so a render
// measured by the bench is the render prod would do — same protocol module,
// same deadline handling, same fake seam.
//
// DB-FREE on purpose: `render.ts` pulls the DB pool in through the breaker
// (failure-watch.ts); a script that only wants to render must not. Adding a
// provider is additive:
//
//   1. add the arm to `imageBackendSchema` (image-catalog.ts),
//   2. `tsc` now FAILS at the switches below (assertNever, fragility rule 1),
//   3. write `providers/<id>.ts`, add the cases, add catalog rows.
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
// It short-circuits BEFORE dispatch, so a new provider inherits it. It is also
// a SPEND guard (scripts/spend-guard-tests.mjs): a provider reachable around it
// would burn real money in every test run.

import { randomUUID } from "crypto";
import { numEnv, truthyEnv } from "@/lib/env-flags";
import type { ImageBackend } from "@/lib/images/image-catalog";
import {
  GENERATION_TIMEOUT_MS,
  SEED_MAX,
  type ImageRenderRequest,
  type OnRenderMeta,
} from "@/lib/images/providers/contract";
import { falRender } from "@/lib/images/providers/fal";
import { novitaRender } from "@/lib/images/providers/novita";
import {
  RenderPendingError,
  runpodCancel,
  runpodPoll,
  runpodRender,
  type RenderTaskHooks,
  type RunpodPollResult,
} from "@/lib/images/providers/runpod";
import { veniceRender } from "@/lib/images/providers/venice";
import { assertNever } from "@/lib/utils";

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
 *  poll (`dispatchPoll`) then completes it — or fails it when the marker is
 *  followed by `_FAIL`, or answers `pending` once first with `_SLOW`. Only
 *  meaningful with hooks; without them it renders. */
export const FAKE_IMAGE_PENDING_MARKER = "FAKE_IMAGE_PENDING";
const FAKE_TASK_PREFIX = "fake-task-";
const fakeTimedOut = new Set<string>();
/** `FAKE_IMAGE_PENDING_SLOW`: the fake poll answers `pending` ONCE before
 *  completing, so a suite can watch the sweeper re-arm a still-running job. */
const fakeSlowPolled = new Set<string>();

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

export interface DispatchOptions {
  /** Opt into the durable-task path (see `RenderTaskHooks`). */
  hooks?: RenderTaskHooks;
  /** Receive what the provider learned about the render (timing, worker,
   *  rate-limit window) — success or failure, at most once. */
  onMeta?: OnRenderMeta;
}

/**
 * Render through the ONE switch: fake seam first, then the provider named by
 * the catalog row's backend. Resolves to the PNG bytes or throws (provider
 * failure / timeout / missing key). No breaker, no DB — `render.ts` adds those.
 */
export async function dispatchRender(
  backend: ImageBackend,
  apiKey: string,
  r: ImageRenderRequest,
  timeoutMs: number = GENERATION_TIMEOUT_MS,
  { hooks, onMeta }: DispatchOptions = {},
): Promise<Uint8Array> {
  if (isFakeImageEnabled()) {
    // Load-test knobs (concurrency-and-memory.md §5): the default 1×1 fake is
    // exactly why the memory profile never showed in test:images. BYTES pads the
    // payload to a realistic size; DELAY holds the request (and its §3.1 slot)
    // open like a real render does. Both 0/absent = classic tiny+instant.
    const delayMs = numEnv(process.env.CHAR_FAKE_IMAGE_DELAY_MS, 0);
    if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
    if (hooks && r.prompt.includes(FAKE_IMAGE_PENDING_MARKER)) {
      const kind = r.prompt.includes(`${FAKE_IMAGE_PENDING_MARKER}_FAIL`) ? "fail-" : r.prompt.includes(`${FAKE_IMAGE_PENDING_MARKER}_SLOW`) ? "slow-" : "";
      const taskId = `${FAKE_TASK_PREFIX}${kind}${randomUUID()}`;
      await hooks.onSubmitted(taskId);
      throw new RenderPendingError(taskId);
    }
    // Fidelity where it matters: the real Venice arm 400s on a seed outside
    // its range, and a fake that accepts it hid audit B12 (a frozen legacy
    // seed failing every retry).
    if (backend.provider === "venice" && Math.abs(r.seed) > SEED_MAX) {
      throw new Error(`fake venice 400: seed must be ≤ ${SEED_MAX}`);
    }
    const bytes = fakeRender(r);
    onMeta?.({ provider: backend.provider, httpStatus: 200, providerMs: delayMs, queueMs: 0, workerId: "fake", rateLimit: null, safety: null });
    return bytes;
  }

  if (!apiKey) throw new Error("image provider credential is not configured");
  const deadline = Date.now() + timeoutMs;

  switch (backend.provider) {
    case "novita":
      return novitaRender(apiKey, r, deadline, onMeta);
    case "runpod":
      return runpodRender(apiKey, backend, r, deadline, hooks, onMeta);
    case "venice":
      return veniceRender(apiKey, backend, r, deadline, onMeta);
    case "fal":
      return falRender(apiKey, backend, r, deadline, onMeta);
    default:
      return assertNever(backend);
  }
}

/** One status read of a durable task — the reclaim sweeper's poll. Bytes on
 *  completion ride the same path as an in-request render. */
export async function dispatchPoll(backend: ImageBackend, apiKey: string, taskId: string): Promise<RunpodPollResult> {
  if (isFakeImageEnabled() && taskId.startsWith(FAKE_TASK_PREFIX)) {
    const timing = { providerMs: 0, queueMs: 0, workerId: "fake" };
    if (taskId.startsWith(`${FAKE_TASK_PREFIX}slow-`) && !fakeSlowPolled.has(taskId)) {
      fakeSlowPolled.add(taskId);
      return { state: "pending" };
    }
    return taskId.startsWith(`${FAKE_TASK_PREFIX}fail-`)
      ? { state: "failed", reason: "fake task failed (FAKE_IMAGE_PENDING_FAIL)", timing }
      : { state: "completed", bytes: fakeRender({ ...FAKE_POLL_REQUEST, prompt: taskId }), timing };
  }
  switch (backend.provider) {
    case "novita":
    case "venice":
    case "fal":
      throw new Error(`${backend.provider} has no durable task API`);
    case "runpod":
      return runpodPoll(apiKey, backend, taskId);
    default:
      return assertNever(backend);
  }
}

/** Stop a durable task nobody will deliver (expired / abandoned). */
export async function dispatchCancel(backend: ImageBackend, apiKey: string, taskId: string): Promise<void> {
  if (isFakeImageEnabled() && taskId.startsWith(FAKE_TASK_PREFIX)) return;
  switch (backend.provider) {
    case "novita":
    case "venice":
    case "fal":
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
