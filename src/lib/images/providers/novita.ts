// Novita async txt2img / img2img wire protocol — submit → poll → download.
// The server-side port of the proven scripts/novita-image.mjs contract.
//
// This file is ONE provider's protocol and nothing else. The wall clock, the
// CHAR_FAKE_IMAGE seam, the img2img strength and the "which provider" decision
// all live in `providers/dispatch.ts` + `providers/contract.ts`, reached only
// through `render.ts` (enforced by scripts/spend-guard-tests.mjs). Keeping
// policy out of here is what makes a second provider additive, not a rewrite.
//
// The API key comes from the image catalog's encrypted credentials (NEVER
// scripts/.env — that file is script-tier). Errors carry upstream detail for
// logUpstreamError but are always classified before anything reaches a client
// (upstream-error.ts discipline).

import { z } from "zod";
import {
  BODY_SLICE,
  RenderHttpError,
  left,
  type ImageRenderRequest,
  type OnRenderMeta,
  type ProviderRender,
} from "@/lib/images/providers/contract";

const NOVITA_BASE = "https://api.novita.ai";
const POLL_INTERVAL_MS = 2_000;

// Provider responses are an external boundary like any other (fragility rule 4):
// parsed with zod, never `as T`. A 200 carrying an HTML error page — proxy, CDN
// interstitial, maintenance splash — must fail INSIDE the "Novita …" error
// vocabulary that upstream-error.ts classifies, not as a bare SyntaxError that
// escapes it on a path which has already reserved credit.
const submitSchema = z.object({ task_id: z.string().min(1) });
const pollSchema = z.object({
  task: z.object({ status: z.string().optional(), reason: z.string().optional() }).optional(),
  images: z.array(z.object({ image_url: z.string().optional() })).optional(),
});

/** `JSON.parse` + `safeParse` behind one throw. Both failure modes are the same
 *  event to an operator — "the body was not the JSON we expect" — and both used
 *  to be able to escape as an unclassified SyntaxError. */
function parseBody<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Novita ${what}: response was not JSON: ${text.slice(0, BODY_SLICE)}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Novita ${what}: unexpected response shape: ${text.slice(0, BODY_SLICE)}`);
  }
  return parsed.data;
}

export const novitaRender: ProviderRender = async (
  apiKey: string,
  r: ImageRenderRequest,
  deadline: number,
  onMeta?: OnRenderMeta,
): Promise<Uint8Array> => {
  const headers = { "content-type": "application/json", authorization: `Bearer ${apiKey}` };

  // Submit (the exact novita-image.mjs body shape: top-level extra + request).
  // img2img is the same contract + image_base64 + strength; width/height are
  // REQUIRED there too (the provider resizes the init image to them).
  const submitRes = await fetch(`${NOVITA_BASE}/v3/async/${r.init ? "img2img" : "txt2img"}`, {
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
        ...(r.init ? { image_base64: r.init.imageBase64, strength: r.init.strength } : {}),
      },
    }),
    signal: left(deadline),
  });
  const submitText = await submitRes.text();
  if (!submitRes.ok) throw new RenderHttpError("Novita submit", submitRes.status, submitText, submitRes.headers);
  const { task_id: taskId } = parseBody(submitSchema, submitText, "submit");

  // Poll until SUCCEED / FAILED / deadline.
  for (;;) {
    if (Date.now() > deadline) throw new Error("Novita generation timed out");
    await new Promise((res) => setTimeout(res, POLL_INTERVAL_MS));
    // Re-checked AFTER the sleep: a deadline landing inside it leaves `left()`
    // at its 1 ms floor, so the read below aborts instantly and surfaces as an
    // opaque AbortError instead of the timeout it actually is. (Runpod had the
    // same shape, where it also cost the durable handoff — providers/runpod.ts.)
    if (Date.now() > deadline) throw new Error("Novita generation timed out");
    const pollRes = await fetch(
      `${NOVITA_BASE}/v3/async/task-result?task_id=${encodeURIComponent(taskId)}`,
      { headers: { authorization: `Bearer ${apiKey}` }, signal: left(deadline) },
    );
    const pollText = await pollRes.text();
    if (!pollRes.ok) throw new RenderHttpError("Novita task-result", pollRes.status, pollText, pollRes.headers);
    const poll = parseBody(pollSchema, pollText, "task-result");
    const status = poll.task?.status;
    if (status === "TASK_STATUS_FAILED") {
      throw new Error(`Novita task failed: ${poll.task?.reason ?? "(no reason given)"}`);
    }
    if (status !== "TASK_STATUS_SUCCEED") continue;

    const url = poll.images?.find((i) => i.image_url)?.image_url;
    if (!url) throw new Error("Novita succeeded but returned no image_url");
    const dl = await fetch(url, { signal: left(deadline) });
    if (!dl.ok) throw new RenderHttpError("Novita image download", dl.status, "", dl.headers);
    // Novita reports no clock of its own; the caller's wall time is the only one.
    onMeta?.({ provider: "novita", httpStatus: 200, providerMs: null, queueMs: null, workerId: null, rateLimit: null, safety: null });
    return new Uint8Array(await dl.arrayBuffer());
  }
};
