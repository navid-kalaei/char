// fal.ai `fal-ai/lora` — any Stable Diffusion checkpoint by URL or Hugging
// Face id, ONE synchronous POST (the queue API is unnecessary inside a 90 s
// deadline), then a download of the image URL the response names. The
// candidate for hosting OUR checkpoints with img2img and no cold-start
// ownership (docs/operations/image-provider-options.md §3).
//
// This file is ONE provider's protocol and nothing else; policy lives in
// `providers/dispatch.ts` + `providers/contract.ts`, reached only through
// `render.ts` (scripts/spend-guard-tests.mjs).
//
// The API key comes from the image catalog's encrypted credentials (NEVER
// scripts/.env). Errors carry a sliced upstream body and the HTTP status as
// data (RenderHttpError).

import { z } from "zod";
import type { FalBackend } from "@/lib/images/image-catalog";
import {
  RenderHttpError,
  left,
  type ImageRenderRequest,
  type OnRenderMeta,
} from "@/lib/images/providers/contract";

const FAL_BASE = "https://fal.run";
const TXT2IMG = "fal-ai/lora";
const IMG2IMG = "fal-ai/lora/image-to-image";
/** fal reports `timings.inference` in seconds. */
const MS_PER_S = 1000;

const resultSchema = z.object({
  images: z.array(z.object({ url: z.string().min(1) })).min(1),
  timings: z.record(z.string(), z.number()).optional(),
});

export async function falRender(
  apiKey: string,
  backend: FalBackend,
  r: ImageRenderRequest,
  deadline: number,
  onMeta?: OnRenderMeta,
): Promise<Uint8Array> {
  const res = await fetch(`${FAL_BASE}/${r.init ? IMG2IMG : TXT2IMG}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Key ${apiKey}` },
    body: JSON.stringify({
      model_name: r.checkpoint,
      model_architecture: backend.architecture,
      prompt: r.prompt,
      negative_prompt: r.negative,
      image_size: { width: r.width, height: r.height },
      num_inference_steps: r.steps,
      guidance_scale: r.guidance,
      scheduler: r.sampler,
      ...(r.seed === -1 ? {} : { seed: r.seed }),
      num_images: 1,
      image_format: "png",
      // Adults-only platform: the host's classifier must not blank our renders.
      enable_safety_checker: false,
      ...(r.init ? { image_url: `data:${r.init.mime};base64,${r.init.imageBase64}`, strength: r.init.strength } : {}),
    }),
    signal: left(deadline),
  });
  const text = await res.text();
  if (!res.ok) {
    onMeta?.({ provider: "fal", httpStatus: res.status, providerMs: null, queueMs: null, workerId: null, rateLimit: null, safety: null });
    throw new RenderHttpError("fal run", res.status, text, res.headers);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`fal run: response was not JSON: ${text.slice(0, 300)}`);
  }
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`fal run: unexpected response shape: ${text.slice(0, 300)}`);
  const url = parsed.data.images[0]?.url;
  if (!url) throw new Error("fal run: succeeded but returned no image url");
  const inference = parsed.data.timings?.inference;
  onMeta?.({
    provider: "fal",
    httpStatus: res.status,
    providerMs: inference === undefined ? null : Math.round(inference * MS_PER_S),
    queueMs: null,
    workerId: null,
    safety: null,
    rateLimit: null,
  });
  const dl = await fetch(url, { signal: left(deadline) });
  if (!dl.ok) throw new RenderHttpError("fal image download", dl.status, "", dl.headers);
  return new Uint8Array(await dl.arrayBuffer());
}
