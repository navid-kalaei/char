// The provider CONTRACT — the types, constants and error every `providers/*`
// module implements against, and every caller of the seam reads.
//
// A LEAF module on purpose: providers import it, `dispatch.ts` imports the
// providers, `render.ts` re-exports all of it. Nothing here may import a
// provider, the DB, or the catalog beyond its types — otherwise a provider
// importing its own contract closes an import cycle.

import type { ImageProvider } from "@/lib/images/image-catalog";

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

/** How much of a bad upstream body travels into a thrown error (and thence to
 *  Sentry). Enough to recognise an HTML interstitial; never a whole page. */
export const BODY_SLICE = 300;

/** Largest seed any provider on the roster accepts — so the NARROWEST of their
 *  ceilings, not ours. Venice documents `seed` as −999999999…999999999 and
 *  **400s** anything outside it; ComfyUI/Runpod take a full int32. This lived as
 *  a bare `2 ** 31 - 1` at three sites (a local `SEED_MAX` in providers/runpod.ts
 *  and two literals in creator-build.ts), none of which knew about Venice — so
 *  when Venice became the primary row, roughly half of all FROZEN creator
 *  portrait seeds were above its ceiling and those portraits failed with
 *  `Invalid request parameters` (caught by probe:creator-portrait, 2026-09-11).
 *  One constant, imported: a seed valid for one provider is valid for all of
 *  them, which is what makes a row swap safe. Widen it only for a value EVERY
 *  arm accepts. */
export const SEED_MAX = 999_999_999;

/** One render, in the vocabulary every SDXL host speaks. Deliberately not
 *  provider-shaped: a provider translates this into its own wire body. */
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
   *  denoising, labelled with the type its bytes really are (a stored master is
   *  WebP). Absent → txt2img. */
  init?: { imageBase64: string; mime: string; strength: number };
}

/** What a provider learned about ONE render that is not in the bytes: its own
 *  clock, its queue, which worker served it, the rate-limit window it is in.
 *  Surfaced through an optional callback so no existing caller changes; the
 *  benchmark harness (scripts/evals/images.ts) is the first consumer. Every
 *  field is nullable — a provider that does not report a thing reports null,
 *  never a guess. */
export interface RenderMeta {
  provider: ImageProvider;
  /** The final HTTP status the bytes (or the failure) came back with. */
  httpStatus: number | null;
  /** Provider-reported GPU/inference time for this render. */
  providerMs: number | null;
  /** Provider-reported time the job waited before a worker took it. */
  queueMs: number | null;
  /** Which worker/host served it, when the provider says. */
  workerId: string | null;
  /** The request-rate window, when the provider exposes one in headers. */
  rateLimit: { limit: number; remaining: number; resetAt: number } | null;
  /** Provider-declared content flags on a SUCCESSFUL render (Venice's
   *  `x-venice-is-*`), null when the provider declares none. These ride on a
   *  200: a violation flag is a render we paid for and stored, so it must be
   *  visible rather than read as clean. Our own screen is still the gate that
   *  blocks (deliver.ts step 7) — this is the host's opinion beside it. */
  safety: { violation: boolean; adultViolation: boolean } | null;
}

export type OnRenderMeta = (meta: RenderMeta) => void;

/** A non-2xx from a provider, with the status kept as DATA so a caller can
 *  tell a 429 from a 500 without parsing the message. The message keeps the
 *  `<what> <status>: <body>` shape upstream-error.ts already classifies. */
export class RenderHttpError extends Error {
  readonly status: number;
  readonly body: string;
  /** From `retry-after` (seconds or HTTP-date) or a `x-ratelimit-reset-*`
   *  header; null when the provider said nothing. */
  readonly retryAfterMs: number | null;
  constructor(what: string, status: number, body: string, headers?: Headers) {
    super(`${what} ${status}: ${body.slice(0, BODY_SLICE)}`);
    this.name = "RenderHttpError";
    this.status = status;
    this.body = body.slice(0, BODY_SLICE);
    this.retryAfterMs = headers ? retryAfterMs(headers) : null;
  }
}

/** Epoch-ms boundary between "a unix timestamp in seconds" and "in ms". */
const UNIX_MS_FLOOR = 1e12;

/** Milliseconds until the provider says try again, from whichever header it
 *  set. `retry-after` is seconds or an HTTP-date; `x-ratelimit-reset-requests`
 *  (Venice) is a unix timestamp. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const ra = headers.get("retry-after");
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = Number(headers.get("x-ratelimit-reset-requests"));
  if (Number.isFinite(reset) && reset > 0) {
    const at = reset > UNIX_MS_FLOOR ? reset : reset * 1000;
    return Math.max(0, at - now);
  }
  return null;
}

/** The rate-limit window from `x-ratelimit-*` headers (Venice shape), or null
 *  when the provider sets none of them. */
export function rateLimitOf(headers: Headers): RenderMeta["rateLimit"] {
  // `Number(null)` is 0, which is finite — read presence first.
  const num = (name: string): number | null => {
    const v = headers.get(name);
    return v === null ? null : Number(v);
  };
  const limit = num("x-ratelimit-limit-requests");
  const remaining = num("x-ratelimit-remaining-requests");
  const reset = num("x-ratelimit-reset-requests");
  if (limit === null || remaining === null || reset === null) return null;
  if (![limit, remaining, reset].every(Number.isFinite)) return null;
  return { limit, remaining, resetAt: reset > UNIX_MS_FLOOR ? reset : reset * 1000 };
}

/** Content flags from the `x-venice-is-*` headers (Venice shape), or null when
 *  the provider set none of them. `x-venice-is-blurred` is deliberately NOT
 *  here: a blurred render is a defective render, so the provider throws on it
 *  rather than reporting it (providers/venice.ts). */
export function safetyOf(headers: Headers): RenderMeta["safety"] {
  const flag = (name: string): boolean | null => {
    const v = headers.get(name);
    return v === null ? null : v.toLowerCase() === "true";
  };
  const violation = flag("x-venice-is-content-violation");
  const adultViolation = flag("x-venice-is-adult-model-content-violation");
  if (violation === null && adultViolation === null) return null;
  return { violation: violation ?? false, adultViolation: adultViolation ?? false };
}

/** Did the host blur the image despite `safe_mode: false`? Then the bytes are
 *  not the render we asked for or paid for (docs.venice.ai response headers). */
export const isBlurred = (headers: Headers): boolean => headers.get("x-venice-is-blurred")?.toLowerCase() === "true";

/** What every `providers/*` module exports. `deadline` is an epoch-ms wall clock
 *  the SEAM owns — a provider may finish early, never late. `onMeta` is called
 *  at most once, with whatever the provider learned, on success OR failure. */
export type ProviderRender = (
  apiKey: string,
  r: ImageRenderRequest,
  deadline: number,
  onMeta?: OnRenderMeta,
) => Promise<Uint8Array>;

/** Remaining budget as an abort signal; always ≥1 ms so a spent deadline still
 *  produces a clean abort rather than a rejected AbortSignal.timeout(0). */
export const left = (deadline: number): AbortSignal => AbortSignal.timeout(Math.max(1, deadline - Date.now()));
