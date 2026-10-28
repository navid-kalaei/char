// The Venice protocol, asserted through a stubbed `fetch`: the wire body we
// send (safe_mode off, watermark off, seed omitted when random), what we read
// back (bytes + timing + rate-limit window), and that a non-2xx surfaces as a
// RenderHttpError whose status is DATA (a 429 with retry-after → retryAfterMs).

import { afterEach, describe, expect, it, vi } from "vitest";
import type { VeniceBackend } from "@/lib/images/image-catalog";
import { RenderHttpError, SEED_MAX, rateLimitOf, retryAfterMs, safetyOf, type ImageRenderRequest, type RenderMeta } from "@/lib/images/providers/contract";
import { veniceRender } from "@/lib/images/providers/venice";

const BACKEND: VeniceBackend = {
  provider: "venice",
  credential: "venice",
  checkpoint: "wai-Illustrious",
  params: { width: 832, height: 1216, steps: 28, guidance: 5, sampler: "euler_ancestral" },
};
const REQ: ImageRenderRequest = {
  checkpoint: "wai-Illustrious",
  prompt: "1girl, adult woman, portrait",
  negative: "blurry",
  width: 832,
  height: 1216,
  steps: 28,
  guidance: 5,
  sampler: "euler_ancestral",
  seed: 7,
};
const DEADLINE = () => Date.now() + 30_000;
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const b64 = Buffer.from(PNG).toString("base64");

function stubFetch(body: string, status = 200, headers: Record<string, string> = {}) {
  const spy = vi.fn(() => Promise.resolve(new Response(body, { status, headers })));
  vi.stubGlobal("fetch", spy);
  return spy;
}
type Call = [string, { method?: string; body?: string } | undefined];
const bodyOf = (spy: ReturnType<typeof stubFetch>): Record<string, unknown> => {
  const call = (spy.mock.calls as unknown as Call[])[0];
  return JSON.parse(call?.[1]?.body ?? "{}") as Record<string, unknown>;
};

afterEach(() => vi.unstubAllGlobals());

describe("veniceRender", () => {
  it("posts the adult-platform body (safe_mode off, watermark off) and decodes the base64 image", async () => {
    const spy = stubFetch(JSON.stringify({ images: [b64], timing: { inferenceDuration: 4200, inferenceQueueTime: 300, total: 4600 } }), 200, {
      "x-ratelimit-limit-requests": "20",
      "x-ratelimit-remaining-requests": "19",
      "x-ratelimit-reset-requests": "1893456000",
    });
    const metas: RenderMeta[] = [];
    const bytes = await veniceRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m));
    expect(Array.from(bytes)).toEqual(Array.from(PNG));
    const body = bodyOf(spy);
    expect(body).toMatchObject({ model: "wai-Illustrious", safe_mode: false, hide_watermark: true, seed: 7, steps: 28, cfg_scale: 5, format: "png" });
    expect(metas).toEqual([
      {
        provider: "venice",
        httpStatus: 200,
        providerMs: 4200,
        queueMs: 300,
        workerId: null,
        rateLimit: { limit: 20, remaining: 19, resetAt: 1893456000 * 1000 },
        safety: null,
      },
    ]);
  });

  it("throws when the host blurred the image despite safe_mode:false — paid bytes we did not ask for", async () => {
    stubFetch(JSON.stringify({ images: [b64] }), 200, { "x-venice-is-blurred": "true" });
    const metas: RenderMeta[] = [];
    await expect(veniceRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m))).rejects.toThrow(/blurred/);
    // Reported before the throw, so the failure is not a silent one.
    expect(metas[0]?.httpStatus).toBe(200);
  });

  it("carries the host's content flags on a delivered render instead of reading it as clean", async () => {
    stubFetch(JSON.stringify({ images: [b64] }), 200, {
      "x-venice-is-content-violation": "false",
      "x-venice-is-adult-model-content-violation": "true",
    });
    const metas: RenderMeta[] = [];
    await veniceRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m));
    expect(metas[0]?.safety).toEqual({ violation: false, adultViolation: true });
  });

  it("omits the seed when the request asks for provider-random (-1)", async () => {
    const spy = stubFetch(JSON.stringify({ images: [b64] }));
    await veniceRender("k", BACKEND, { ...REQ, seed: -1 }, DEADLINE());
    expect("seed" in bodyOf(spy)).toBe(false);
  });

  it("surfaces a 429 as RenderHttpError with the status as data and retry-after honoured", async () => {
    stubFetch("rate limited", 429, { "retry-after": "12" });
    const metas: RenderMeta[] = [];
    const err = await veniceRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RenderHttpError);
    if (err instanceof RenderHttpError) {
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBe(12_000);
      expect(err.message).toBe("Venice generate 429: rate limited");
    }
    expect(metas[0]?.httpStatus).toBe(429);
  });

  it("degrades a missing/odd timing block to null meta rather than a failed render", async () => {
    stubFetch(JSON.stringify({ images: [b64], timing: { somethingElse: 1 } }));
    const metas: RenderMeta[] = [];
    await veniceRender("k", BACKEND, REQ, DEADLINE(), (m) => metas.push(m));
    expect(metas[0]).toMatchObject({ providerMs: null, queueMs: null, rateLimit: null });
  });

  it("rejects an img2img request outright — the catalog refine keeps Venice off that path", async () => {
    const spy = stubFetch(JSON.stringify({ images: [b64] }));
    await expect(veniceRender("k", BACKEND, { ...REQ, init: { imageBase64: b64, mime: "image/webp", strength: 0.65 } }, DEADLINE())).rejects.toThrow(/no img2img/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a 200 that is not the JSON we expect fails inside the Venice vocabulary", async () => {
    stubFetch("<html>maintenance</html>");
    await expect(veniceRender("k", BACKEND, REQ, DEADLINE())).rejects.toThrow(/Venice generate: response was not JSON/);
  });
});

describe("contract helpers", () => {
  it("retryAfterMs reads seconds, an HTTP-date, or a unix reset (s or ms)", () => {
    const now = 1_700_000_000_000;
    expect(retryAfterMs(new Headers({ "retry-after": "5" }), now)).toBe(5000);
    expect(retryAfterMs(new Headers({ "retry-after": new Date(now + 8000).toUTCString() }), now)).toBeGreaterThan(6000);
    expect(retryAfterMs(new Headers({ "x-ratelimit-reset-requests": String((now + 30_000) / 1000) }), now)).toBe(30_000);
    expect(retryAfterMs(new Headers({ "x-ratelimit-reset-requests": String(now + 30_000) }), now)).toBe(30_000);
    expect(retryAfterMs(new Headers(), now)).toBeNull();
  });
  it("rateLimitOf is all-or-nothing", () => {
    expect(rateLimitOf(new Headers({ "x-ratelimit-limit-requests": "20" }))).toBeNull();
  });
  it("SEED_MAX is inside Venice's documented seed range — the narrowest on the roster", () => {
    // Venice documents seed as −999999999…999999999 and 400s anything outside
    // it. Half of all frozen creator portrait seeds were above that ceiling
    // when the seed range was a per-arm int32 literal, so this pins the shared
    // constant to the provider that binds it. A wider value here means a
    // provider-specific clamp is now required, not a bigger number.
    expect(SEED_MAX).toBeLessThanOrEqual(999_999_999);
    expect(SEED_MAX).toBeGreaterThan(0);
  });
  it("a seed at the ceiling rides the wire unchanged (no silent clamp)", async () => {
    const spy = stubFetch(JSON.stringify({ images: [b64] }));
    await veniceRender("k", BACKEND, { ...REQ, seed: SEED_MAX }, DEADLINE());
    expect(bodyOf(spy).seed).toBe(SEED_MAX);
  });
  it("safetyOf is null only when the host set NO flag", () => {
    expect(safetyOf(new Headers())).toBeNull();
    expect(safetyOf(new Headers({ "x-venice-is-content-violation": "false" }))).toEqual({ violation: false, adultViolation: false });
    expect(safetyOf(new Headers({ "x-venice-is-adult-model-content-violation": "TRUE" }))).toEqual({ violation: false, adultViolation: true });
  });
});
