// Venice (api.venice.ai) image generation — ONE synchronous POST, bytes in
// the response. The hosted, fixed-roster SDXL host the provider survey picked
// as the primary txt2img candidate (docs/operations/image-provider-options.md).
//
// This file is ONE provider's protocol and nothing else; policy lives in
// `providers/dispatch.ts` + `providers/contract.ts`, reached only through
// `render.ts` (scripts/spend-guard-tests.mjs).
//
// What Venice does NOT have: img2img (inpaint was retired 2025-05) and a
// durable job id. The catalog refine keeps `img2img` off Venice rows, so
// `r.init` here is a caller bug, not a provider limitation to paper over.
//
// The API key comes from the image catalog's encrypted credentials (NEVER
// scripts/.env). Errors carry a sliced upstream body and the HTTP status as
// data (RenderHttpError) so a 429 is classifiable without regex.

import { z } from "zod";
import type { VeniceBackend } from "@/lib/images/image-catalog";
import {
  RenderHttpError,
  isBlurred,
  left,
  rateLimitOf,
  safetyOf,
  type ImageRenderRequest,
  type OnRenderMeta,
} from "@/lib/images/providers/contract";

const VENICE_BASE = "https://api.venice.ai/api/v1";

// The response is an external boundary (fragility rule 4): parsed, never `as`.
// `timing` is documented loosely, so every field is optional — a shape drift
// degrades to null meta, never to a failed render.
const generateSchema = z.object({
  images: z.array(z.string().min(1)).min(1),
  timing: z
    .object({
      inferenceDuration: z.number().optional(),
      inferenceQueueTime: z.number().optional(),
      total: z.number().optional(),
    })
    .optional(),
});

function decodeImage(data: string): Uint8Array {
  const comma = data.indexOf(",");
  return new Uint8Array(Buffer.from(comma >= 0 && data.startsWith("data:") ? data.slice(comma + 1) : data, "base64"));
}

export async function veniceRender(
  apiKey: string,
  backend: VeniceBackend,
  r: ImageRenderRequest,
  deadline: number,
  onMeta?: OnRenderMeta,
): Promise<Uint8Array> {
  if (r.init) throw new Error("Venice has no img2img — the catalog refine should have kept this row off the reference path");
  void backend; // the row's checkpoint already rides on `r`; the arm exists for the switch
  const res = await fetch(`${VENICE_BASE}/image/generate`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: r.checkpoint,
      prompt: r.prompt,
      negative_prompt: r.negative,
      width: r.width,
      height: r.height,
      steps: r.steps,
      cfg_scale: r.guidance,
      // -1 = provider-random on our side; Venice picks its own when the field is absent.
      ...(r.seed === -1 ? {} : { seed: r.seed }),
      format: "png",
      // Adults-only platform: never let the host blur, and never ship its mark.
      safe_mode: false,
      hide_watermark: true,
      return_binary: false,
    }),
    signal: left(deadline),
  });
  const text = await res.text();
  const rateLimit = rateLimitOf(res.headers);
  const safety = safetyOf(res.headers);
  if (!res.ok) {
    onMeta?.({ provider: "venice", httpStatus: res.status, providerMs: null, queueMs: null, workerId: null, rateLimit, safety });
    throw new RenderHttpError("Venice generate", res.status, text, res.headers);
  }
  // A 200 can still not be the render we asked for. We send `safe_mode: false`
  // on every call, so a blurred image means the host overrode us — defective
  // bytes we already paid for, and the delivery tail would store and bill them
  // as clean. Fail instead: the caller refunds the hold and purges (deliver.ts
  // `recordRenderFailure`). The violation flags are reported, not thrown on —
  // our own fail-closed screen is the gate, and their behaviour on an
  // uncensored roster model is unmeasured (image-provider-options.md §3e).
  if (isBlurred(res.headers)) {
    onMeta?.({ provider: "venice", httpStatus: res.status, providerMs: null, queueMs: null, workerId: null, rateLimit, safety });
    throw new Error("Venice generate: host blurred the image despite safe_mode:false (x-venice-is-blurred)");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Venice generate: response was not JSON: ${text.slice(0, 300)}`);
  }
  const parsed = generateSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Venice generate: unexpected response shape: ${text.slice(0, 300)}`);
  const first = parsed.data.images[0];
  if (!first) throw new Error("Venice generate: succeeded but returned no image");
  onMeta?.({
    provider: "venice",
    httpStatus: res.status,
    providerMs: parsed.data.timing?.inferenceDuration ?? null,
    queueMs: parsed.data.timing?.inferenceQueueTime ?? null,
    workerId: null,
    rateLimit,
    safety,
  });
  return decodeImage(first);
}
