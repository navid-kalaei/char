// The image-render SEAM — the ONE thing `generate.ts` calls, and the only
// module in `src/` outside `providers/` allowed to know a provider exists
// (scripts/spend-guard-tests.mjs).
//
// What lives here vs. one level down:
//   • `providers/dispatch.ts` — the ONE provider switch + the CHAR_FAKE_IMAGE
//     seam, DB-free, shared with the benchmark harness so a measured render is
//     the render prod does.
//   • `providers/contract.ts` — the request/meta types, the 90 s wall clock,
//     the img2img strength.
//   • HERE — the per-provider breaker (failure-watch.ts, which is what drags
//     the DB in), and every re-export a caller in the app reads from this path.
//
// `generate.ts` is never edited for a new provider. The exhaustiveness error in
// dispatch.ts is the whole enforcement.

import { noteProviderRender } from "@/lib/images/failure-watch";
import type { ImageBackend } from "@/lib/images/image-catalog";
import { dispatchCancel, dispatchPoll, dispatchRender } from "@/lib/images/providers/dispatch";
import type { ImageRenderRequest, OnRenderMeta } from "@/lib/images/providers/contract";
import { RenderPendingError, type RenderTaskHooks, type RunpodPollResult } from "@/lib/images/providers/runpod";

export {
  GENERATION_TIMEOUT_MS,
  IMG2IMG_STRENGTH,
  RenderHttpError,
  SEED_MAX,
  type ImageRenderRequest,
  type OnRenderMeta,
  type ProviderRender,
  type RenderMeta,
} from "@/lib/images/providers/contract";
export {
  FAKE_IMAGE_FAIL_MARKER,
  FAKE_IMAGE_PENDING_MARKER,
  FAKE_IMAGE_TIMEOUT_ONCE_MARKER,
  isFakeImageEnabled,
} from "@/lib/images/providers/dispatch";
export { RenderPendingError, type RenderTaskHooks } from "@/lib/images/providers/runpod";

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
 * the per-provider breaker (failure-watch.ts). A pending handoff is NEUTRAL to
 * the breaker: the job is still running (a cold worker warming up is not an
 * outage), and counting it as a failure let one cold 4-image batch 503 every
 * user for the whole open window (image-flows-audit-2026-09 S2).
 */
export async function renderImage(
  backend: ImageBackend,
  apiKey: string,
  r: ImageRenderRequest,
  timeoutMs?: number,
  hooks?: RenderTaskHooks,
  onMeta?: OnRenderMeta,
): Promise<Uint8Array> {
  try {
    const bytes = await dispatchRender(backend, apiKey, r, timeoutMs, { hooks, onMeta });
    noteProviderRender(backend.provider, "ok");
    return bytes;
  } catch (err) {
    if (!(err instanceof RenderPendingError)) noteProviderRender(backend.provider, "failed");
    throw err;
  }
}

/** One status read of a durable task — the reclaim sweeper's poll. */
export function pollRenderTask(backend: ImageBackend, apiKey: string, taskId: string): Promise<RunpodPollResult> {
  return dispatchPoll(backend, apiKey, taskId);
}

/** Stop a durable task nobody will deliver (expired / abandoned). */
export function cancelRenderTask(backend: ImageBackend, apiKey: string, taskId: string): Promise<void> {
  return dispatchCancel(backend, apiKey, taskId);
}
