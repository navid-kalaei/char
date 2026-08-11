// Novita async txt2img client (image-generator.md §5 step 7) — the server-side
// port of the proven scripts/novita-image.mjs contract: submit → poll → download,
// one hard wall-clock deadline across all three. The API key comes from the
// image catalog's encrypted credentials (NEVER scripts/.env — that file is
// script-tier). Errors carry upstream detail for logUpstreamError but are always
// classified before anything reaches a client (upstream-error.ts discipline).
//
// ── CHAR_FAKE_IMAGE (dev/test seam) ──────────────────────────────────────────
// Fakes ONLY the image provider's HTTP calls: returns unique valid PNG bytes
// with zero network + zero spend, so metering, hashing, R2 storage, the screen,
// and the ledger all run as REAL production code. Triple-contained exactly like
// CHAR_FAKE_INFERENCE:
//   1. isFakeImageEnabled() requires NODE_ENV !== "production" AND the flag.
//   2. Default off — absent flag means the real provider.
//   3. scripts/check-env.mjs ERRORS if CHAR_FAKE_IMAGE appears in a prod env file.
// A "FAKE_IMAGE_FAIL" marker in the prompt makes the fake THROW like a provider
// outage, so one booted test server can exercise the refund path per-request.

import { randomUUID } from "crypto";
import { numEnv, truthyEnv } from "@/lib/env-flags";

const NOVITA_BASE = "https://api.novita.ai";
const POLL_INTERVAL_MS = 2_000;
/** Hard wall-clock budget for submit + poll + download (spec §5: 90 s). Far
 *  inside RESERVE_TTL_MIN (10 min, billing/timing.ts), so the wallet sweep can
 *  never race an in-flight generation. */
export const GENERATION_TIMEOUT_MS = 90_000;

export function isFakeImageEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && truthyEnv(process.env.CHAR_FAKE_IMAGE);
}

/** Prompt marker that makes the FAKE provider fail (refund-path testing). */
export const FAKE_IMAGE_FAIL_MARKER = "FAKE_IMAGE_FAIL";

// A minimal valid 1x1 PNG; unique trailing bytes per call so every fake
// generation gets a distinct content hash (hash = the R2 key + provenance id —
// a fixed fake would alias every test image onto one blob).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export interface NovitaRender {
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
}

/** Generate one image; resolves to the PNG bytes or throws (provider failure /
 *  timeout / missing key). The caller owns refund + error classification. */
export async function novitaTxt2Img(apiKey: string, r: NovitaRender): Promise<Uint8Array> {
  if (isFakeImageEnabled()) {
    console.warn("⚠ FAKE IMAGE PROVIDER ACTIVE — no real Novita call, unique synthetic PNG bytes.");
    if (r.prompt.includes(FAKE_IMAGE_FAIL_MARKER)) {
      throw new Error("fake image provider failure (FAKE_IMAGE_FAIL)");
    }
    // Load-test knobs (concurrency-and-memory.md §5): the default 1×1 fake is
    // exactly why the memory profile never showed in test:images. BYTES pads
    // the payload to a realistic size; DELAY holds the request (and its §3.1
    // slot) open like a real render does. Both 0/absent = classic tiny+instant.
    const delayMs = numEnv(process.env.CHAR_FAKE_IMAGE_DELAY_MS, 0);
    if (delayMs > 0) await new Promise((res) => setTimeout(res, delayMs));
    const targetBytes = numEnv(process.env.CHAR_FAKE_IMAGE_BYTES, 0);
    const unique = Buffer.concat([PNG_1X1, Buffer.from(`char-fake-${randomUUID()}`)]);
    if (targetBytes <= unique.length) return unique;
    return Buffer.concat([unique, Buffer.alloc(targetBytes - unique.length, 0x42)]);
  }

  if (!apiKey) throw new Error("image provider credential is not configured");
  const deadline = Date.now() + GENERATION_TIMEOUT_MS;
  const headers = { "content-type": "application/json", authorization: `Bearer ${apiKey}` };

  // Submit (the exact novita-image.mjs body shape: top-level extra + request).
  const submitRes = await fetch(`${NOVITA_BASE}/v3/async/txt2img`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      extra: { response_image_type: "png" },
      request: {
        model_name: r.checkpoint,
        prompt: r.prompt,
        negative_prompt: r.negative,
        width: r.width,
        height: r.height,
        image_num: 1,
        steps: r.steps,
        guidance_scale: r.guidance,
        sampler_name: r.sampler,
        seed: r.seed,
      },
    }),
    signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
  });
  const submitText = await submitRes.text();
  if (!submitRes.ok) throw new Error(`Novita submit ${submitRes.status}: ${submitText.slice(0, 300)}`);
  const taskId = (JSON.parse(submitText) as { task_id?: string }).task_id;
  if (!taskId) throw new Error(`Novita submit: no task_id in response: ${submitText.slice(0, 300)}`);

  // Poll until SUCCEED / FAILED / deadline.
  for (;;) {
    if (Date.now() > deadline) throw new Error("Novita generation timed out");
    await new Promise((res) => setTimeout(res, POLL_INTERVAL_MS));
    const pollRes = await fetch(
      `${NOVITA_BASE}/v3/async/task-result?task_id=${encodeURIComponent(taskId)}`,
      { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) },
    );
    const pollText = await pollRes.text();
    if (!pollRes.ok) throw new Error(`Novita task-result ${pollRes.status}: ${pollText.slice(0, 300)}`);
    const poll = JSON.parse(pollText) as {
      task?: { status?: string; reason?: string };
      images?: Array<{ image_url?: string }>;
    };
    const status = poll.task?.status;
    if (status === "TASK_STATUS_FAILED") {
      throw new Error(`Novita task failed: ${poll.task?.reason ?? "(no reason given)"}`);
    }
    if (status !== "TASK_STATUS_SUCCEED") continue;

    const url = poll.images?.find((i) => i.image_url)?.image_url;
    if (!url) throw new Error("Novita succeeded but returned no image_url");
    const dl = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
    if (!dl.ok) throw new Error(`Novita image download ${dl.status}`);
    return new Uint8Array(await dl.arrayBuffer());
  }
}
