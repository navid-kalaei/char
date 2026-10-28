// The fal.ai `fal-ai/lora` protocol through a stubbed `fetch`: txt2img vs
// img2img endpoint choice, the body (safety checker OFF, scheduler = our
// sampler string), the second fetch for the image URL, timing → meta, and a
// non-2xx as RenderHttpError.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { FalBackend } from "@/lib/images/image-catalog";
import { RenderHttpError, type ImageRenderRequest, type RenderMeta } from "@/lib/images/providers/contract";
import { falRender } from "@/lib/images/providers/fal";

const BACKEND: FalBackend = {
  provider: "fal",
  credential: "fal",
  checkpoint: "https://civitai.com/api/download/models/123",
  architecture: "sdxl",
  params: { width: 832, height: 1216, steps: 30, guidance: 5, sampler: "DPM++ 2M Karras" },
};
const REQ: ImageRenderRequest = {
  checkpoint: BACKEND.checkpoint,
  prompt: "adult woman, portrait",
  negative: "blurry",
  width: 832,
  height: 1216,
  steps: 30,
  guidance: 5,
  sampler: "DPM++ 2M Karras",
  seed: 7,
};
const DEADLINE = () => Date.now() + 30_000;
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function stubFetch(...replies: Response[]) {
  let i = 0;
  const spy = vi.fn(() => Promise.resolve((replies[Math.min(i++, replies.length - 1)] as Response).clone()));
  vi.stubGlobal("fetch", spy);
  return spy;
}
type Call = [string, { method?: string; body?: string } | undefined];
const calls = (spy: ReturnType<typeof stubFetch>) => spy.mock.calls as unknown as Call[];
const bodyOf = (call: Call | undefined): Record<string, unknown> => JSON.parse(call?.[1]?.body ?? "{}") as Record<string, unknown>;
const result = (timings?: Record<string, number>) =>
  new Response(JSON.stringify({ images: [{ url: "https://cdn.fal/x.png", width: 832, height: 1216 }], seed: 7, timings }), { status: 200 });
const image = () => new Response(PNG, { status: 200 });

afterEach(() => vi.unstubAllGlobals());

describe("falRender", () => {
  it("txt2img: posts to fal-ai/lora with the safety checker OFF, then downloads the image url", async () => {
    const spy = stubFetch(result({ inference: 4.25 }), image());
    const metas: RenderMeta[] = [];
    const bytes = await falRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m));
    expect(Array.from(bytes)).toEqual(Array.from(PNG));
    const [run, dl] = calls(spy);
    expect(run?.[0]).toBe("https://fal.run/fal-ai/lora");
    expect(bodyOf(run)).toMatchObject({
      model_name: BACKEND.checkpoint,
      model_architecture: "sdxl",
      scheduler: "DPM++ 2M Karras",
      enable_safety_checker: false,
      num_inference_steps: 30,
      guidance_scale: 5,
      seed: 7,
      image_size: { width: 832, height: 1216 },
    });
    expect(dl?.[0]).toBe("https://cdn.fal/x.png");
    expect(metas).toEqual([{ provider: "fal", httpStatus: 200, safety: null, providerMs: 4250, queueMs: null, workerId: null, rateLimit: null }]);
  });

  it("img2img: routes to /image-to-image with a data-URI init and the strength", async () => {
    const spy = stubFetch(result(), image());
    await falRender("k", BACKEND, { ...REQ, init: { imageBase64: "QUJD", mime: "image/webp", strength: 0.65 } }, DEADLINE());
    const [run] = calls(spy);
    expect(run?.[0]).toBe("https://fal.run/fal-ai/lora/image-to-image");
    // The data URI carries the type the reference bytes REALLY are (a stored
    // master is WebP) — never a hardcoded PNG label.
    expect(bodyOf(run)).toMatchObject({ image_url: "data:image/webp;base64,QUJD", strength: 0.65 });
  });

  it("a non-2xx is a RenderHttpError carrying the status", async () => {
    stubFetch(new Response("nope", { status: 503 }));
    const err = await falRender("k", BACKEND, REQ, DEADLINE()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RenderHttpError);
    if (err instanceof RenderHttpError) expect(err.status).toBe(503);
  });

  it("a missing timings block is null meta, not a failure", async () => {
    stubFetch(result(), image());
    const metas: RenderMeta[] = [];
    await falRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m));
    expect(metas[0]?.providerMs).toBeNull();
  });
});
