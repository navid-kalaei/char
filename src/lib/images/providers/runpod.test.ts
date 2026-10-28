// The Runpod (worker-comfyui) protocol, asserted through a stubbed `fetch` so
// what's tested is the real run → status → decode path: the request body the
// worker sees (graph + reference upload + job cap), the response validation
// discipline novita.test.ts established (B4), and the two deadline behaviours
// (cancel vs. pending) the reclaim design depends on.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunpodBackend } from "@/lib/images/image-catalog";
import { RenderPendingError, runpodPoll, runpodRender } from "@/lib/images/providers/runpod";
import type { ImageRenderRequest } from "@/lib/images/render";
import { isTimeoutError } from "@/lib/inference/upstream-error";

const BACKEND: RunpodBackend = {
  provider: "runpod",
  credential: "runpod",
  endpointId: "ep123",
  checkpoint: "cyber.safetensors",
  family: "sdxl",
  clipSkip: 2,
  params: { width: 832, height: 1216, steps: 30, guidance: 5, sampler: "dpmpp_2m", scheduler: "karras" },
};
const ANIMA: RunpodBackend = {
  ...BACKEND,
  checkpoint: "realDream.safetensors",
  family: "anima",
  textEncoder: "qwen_3_06b_base.safetensors",
  vae: "qwen_image_vae.safetensors",
  params: { ...BACKEND.params, sampler: "euler", scheduler: "simple" },
};
const REQ: ImageRenderRequest = {
  checkpoint: "cyber.safetensors",
  prompt: "a portrait",
  negative: "blurry",
  width: 832,
  height: 1216,
  steps: 30,
  guidance: 5,
  sampler: "dpmpp_2m",
  seed: 7,
};

const DEADLINE = () => Date.now() + 30_000;
/** A durable job's own cap (RENDER_TASK_RETENTION_MS in production). */
const JOB_BUDGET_MS = 25 * 60_000;
const res = (body: string, status = 200) => new Response(body, { status });
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const completed = (data = Buffer.from(PNG).toString("base64")) =>
  res(JSON.stringify({ status: "COMPLETED", output: { images: [{ data }] } }));

function stubFetch(first: Response, ...rest: Response[]) {
  const replies = [first, ...rest];
  let i = 0;
  const spy = vi.fn(() => Promise.resolve((replies[Math.min(i++, replies.length - 1)] ?? first).clone()));
  vi.stubGlobal("fetch", spy);
  return spy;
}

type Call = [string, { method?: string; body?: string } | undefined];
const callsOf = (spy: ReturnType<typeof stubFetch>) => spy.mock.calls as unknown as Call[];
const bodyOf = (call: Call): Record<string, unknown> => JSON.parse(call[1]?.body ?? "{}") as Record<string, unknown>;

afterEach(() => vi.unstubAllGlobals());

const HTML = "<!doctype html><html><body>502 Bad Gateway</body></html>";

describe("runpodRender request shape", () => {
  it("POSTs the ComfyUI graph with the job cap and decodes the base64 output", async () => {
    const spy = stubFetch(res(JSON.stringify({ id: "job1" })), completed());
    await expect(runpodRender("k", BACKEND, REQ, DEADLINE())).resolves.toEqual(PNG);
    const [runCall, statusCall] = callsOf(spy);
    expect(runCall?.[0]).toBe("https://api.runpod.ai/v2/ep123/run");
    const body = bodyOf(runCall as Call);
    const input = body.input as { workflow: Record<string, { class_type: string; inputs: Record<string, unknown> }>; images?: unknown };
    expect(input.images).toBeUndefined();
    expect(input.workflow.loader?.class_type).toBe("CheckpointLoaderSimple");
    expect(input.workflow.clip_skip?.inputs.stop_at_clip_layer).toBe(-2);
    expect(input.workflow.sampler?.inputs).toMatchObject({ seed: 7, steps: 30, cfg: 5, sampler_name: "dpmpp_2m", scheduler: "karras", denoise: 1 });
    expect((body.policy as { executionTimeout: number }).executionTimeout).toBeGreaterThan(20_000);
    expect(statusCall?.[0]).toBe("https://api.runpod.ai/v2/ep123/status/job1");
  });

  it("a DURABLE job is capped by the sweeper's window, not by this request's clock", async () => {
    // The whole premise of `pending` is that the job outlives the request, so
    // the cap we hand the worker has to outlive it too. Capping at the request
    // deadline meant every reclaim read back `FAILED: executionTimeout
    // exceeded` — the durable path could never deliver a single late image.
    const spy = stubFetch(res(JSON.stringify({ id: "job1" })), completed());
    await runpodRender("k", BACKEND, REQ, DEADLINE(), { onSubmitted: vi.fn(), jobBudgetMs: JOB_BUDGET_MS });
    const policy = bodyOf(callsOf(spy)[0] as Call).policy as { executionTimeout: number };
    expect(policy.executionTimeout).toBe(JOB_BUDGET_MS);
  });

  it("img2img uploads the reference by name and points LoadImage at it", async () => {
    const spy = stubFetch(res(JSON.stringify({ id: "job1" })), completed());
    await runpodRender("k", ANIMA, { ...REQ, init: { imageBase64: "AAAA", mime: "image/webp", strength: 0.65 } }, DEADLINE());
    const input = bodyOf(callsOf(spy)[0] as Call).input as {
      workflow: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
      images: { name: string; image: string }[];
    };
    // The upload name's extension follows the reference bytes' real type (a
    // stored master is WebP) — the worker's allowlist and LoadImage both see it.
    expect(input.images).toEqual([{ name: "ref.webp", image: "AAAA" }]);
    expect(input.workflow.init_image?.inputs.image).toBe("ref.webp");
    expect(input.workflow.sampler?.inputs.denoise).toBe(0.65);
    expect(input.workflow.loader?.class_type).toBe("UNETLoader");
    expect(input.workflow.clip_loader?.inputs.type).toBe("stable_diffusion");
  });

  it("replaces the -1 seed with a concrete one (ComfyUI has no random seed)", async () => {
    const spy = stubFetch(res(JSON.stringify({ id: "job1" })), completed());
    await runpodRender("k", BACKEND, { ...REQ, seed: -1 }, DEADLINE());
    const wf = bodyOf(callsOf(spy)[0] as Call).input as { workflow: Record<string, { inputs: Record<string, unknown> }> };
    const seed = wf.workflow.sampler?.inputs.seed;
    expect(typeof seed).toBe("number");
    expect(seed).toBeGreaterThanOrEqual(0);
  });

  it("strips a data-URI prefix on the way out", async () => {
    stubFetch(res(JSON.stringify({ id: "job1" })), completed(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`));
    await expect(runpodRender("k", BACKEND, REQ, DEADLINE())).resolves.toEqual(PNG);
  });
});

describe("runpodRender response validation (B4 discipline)", () => {
  it("classifies an HTML body on run instead of throwing SyntaxError", async () => {
    stubFetch(res(HTML));
    await expect(runpodRender("k", BACKEND, REQ, DEADLINE())).rejects.toThrow(/^Runpod run: response was not JSON: <!doctype html/);
  });

  it("rejects a JSON run body without an id", async () => {
    stubFetch(res(JSON.stringify({ error: "invalid api key" })));
    await expect(runpodRender("k", BACKEND, REQ, DEADLINE())).rejects.toThrow(/^Runpod run: unexpected response shape/);
  });

  it("carries the HTTP status + body on a non-2xx run", async () => {
    stubFetch(res(JSON.stringify({ status: 401, detail: "invalid api key" }), 401));
    await expect(runpodRender("k", BACKEND, REQ, DEADLINE())).rejects.toThrow(/^Runpod run 401: .*invalid api key/);
  });

  it("a FAILED job throws in the Runpod vocabulary and is NOT a timeout", async () => {
    stubFetch(res(JSON.stringify({ id: "job1" })), res(JSON.stringify({ status: "FAILED", error: "CUDA out of memory" })));
    const err = await runpodRender("k", BACKEND, REQ, DEADLINE()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/^Runpod job FAILED: CUDA out of memory/);
    expect(isTimeoutError(err)).toBe(false);
  }, 10_000);

  it("a COMPLETED job with no image is an error, not empty bytes", async () => {
    stubFetch(res(JSON.stringify({ id: "job1" })), res(JSON.stringify({ status: "COMPLETED", output: { images: [] } })));
    await expect(runpodRender("k", BACKEND, REQ, DEADLINE())).rejects.toThrow(/COMPLETED but returned no image/);
  }, 10_000);
});

describe("runpodRender at the deadline", () => {
  it("without hooks: cancels the job and throws a timeout-shaped error", async () => {
    const spy = stubFetch(res(JSON.stringify({ id: "job1" })), res(JSON.stringify({ status: "IN_PROGRESS" })), res("{}"));
    const err = await runpodRender("k", BACKEND, REQ, Date.now() + 1).catch((e: unknown) => e);
    expect(isTimeoutError(err)).toBe(true);
    const cancel = callsOf(spy).find(([url]) => url.includes("/cancel/job1"));
    expect(cancel?.[1]?.method).toBe("POST");
  }, 10_000);

  it("with hooks: a throwing onSubmitted cancels the job nobody owns and rethrows (audit S9)", async () => {
    const spy = stubFetch(res(JSON.stringify({ id: "job1", status: "IN_QUEUE" })), res("", 200));
    const boom = new Error("task-row insert failed");
    const err = await runpodRender("k", BACKEND, REQ, DEADLINE(), { onSubmitted: () => Promise.reject(boom), jobBudgetMs: JOB_BUDGET_MS }).catch(
      (e: unknown) => e,
    );
    expect(err).toBe(boom);
    await vi.waitFor(() => expect(callsOf(spy).find(([url]) => url.includes("/cancel/job1"))?.[1]?.method).toBe("POST"));
  });

  it("with hooks: reports the job id first, then surfaces RenderPendingError instead of cancelling", async () => {
    const spy = stubFetch(res(JSON.stringify({ id: "job1" })), res(JSON.stringify({ status: "IN_QUEUE" })));
    const onSubmitted = vi.fn();
    const err = await runpodRender("k", BACKEND, REQ, Date.now() + 1, { onSubmitted, jobBudgetMs: JOB_BUDGET_MS }).catch((e: unknown) => e);
    expect(onSubmitted).toHaveBeenCalledWith("job1");
    expect(err).toBeInstanceOf(RenderPendingError);
    expect((err as RenderPendingError).taskId).toBe("job1");
    expect(callsOf(spy).some(([url]) => url.includes("/cancel/"))).toBe(false);
  }, 10_000);
});

// The deadline that lands INSIDE the 2 s poll sleep — the ordinary case for a
// job that outlives its request, and the one `stubFetch` above cannot see,
// because it resolves whatever signal it is handed. The status read carries
// what is LEFT of the budget; once that is spent the read aborts in ~1 ms, and
// the AbortError used to escape as a plain provider timeout: no RenderPendingError
// (so the durable handoff never happened and the caller refunded + dropped the
// image) and no cancel (so the job kept running on our money). Measured live:
// exactly one image of every 4-image batch took this path.
describe("runpodRender when the deadline lands mid-sleep (abort-aware fetch)", () => {
  /** Like `stubFetch`, but a request whose signal aborts REJECTS, as fetch does. */
  function stubAbortableFetch(first: Response, ...rest: Response[]) {
    const replies = [first, ...rest];
    let i = 0;
    const spy = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      const reply = (replies[Math.min(i++, replies.length - 1)] ?? first).clone();
      const signal = init?.signal;
      if (!signal) return Promise.resolve(reply);
      if (signal.aborted) return Promise.reject(signal.reason as Error);
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
        setTimeout(() => resolve(reply), 0);
      });
    });
    vi.stubGlobal("fetch", spy);
    return spy as unknown as ReturnType<typeof stubFetch>;
  }

  /** Long enough to survive the /run round trip, short enough that the first
   *  POLL_INTERVAL_MS sleep steps over it. */
  const MID_SLEEP = 1_000;

  it("with hooks: still hands the job to the sweeper instead of failing it", async () => {
    const spy = stubAbortableFetch(res(JSON.stringify({ id: "job1" })), res(JSON.stringify({ status: "IN_QUEUE" })));
    const onSubmitted = vi.fn();
    const err = await runpodRender("k", BACKEND, REQ, Date.now() + MID_SLEEP, { onSubmitted, jobBudgetMs: JOB_BUDGET_MS }).catch(
      (e: unknown) => e,
    );
    expect(onSubmitted).toHaveBeenCalledWith("job1");
    expect(err).toBeInstanceOf(RenderPendingError);
    expect(callsOf(spy).some(([url]) => url.includes("/cancel/"))).toBe(false);
  }, 10_000);

  it("without hooks: still cancels the job, so nobody pays for output nobody can bill", async () => {
    const spy = stubAbortableFetch(res(JSON.stringify({ id: "job1" })), res(JSON.stringify({ status: "IN_PROGRESS" })), res("{}"));
    const err = await runpodRender("k", BACKEND, REQ, Date.now() + MID_SLEEP).catch((e: unknown) => e);
    expect(isTimeoutError(err)).toBe(true);
    expect(callsOf(spy).find(([url]) => url.includes("/cancel/job1"))?.[1]?.method).toBe("POST");
  }, 10_000);
});

describe("runpodPoll (the sweeper's read)", () => {
  it("maps the worker states onto pending / completed / failed", async () => {
    stubFetch(res(JSON.stringify({ status: "IN_QUEUE" })));
    await expect(runpodPoll("k", BACKEND, "j")).resolves.toEqual({ state: "pending" });
    stubFetch(completed());
    await expect(runpodPoll("k", BACKEND, "j")).resolves.toEqual({
      state: "completed",
      bytes: PNG,
      timing: { providerMs: null, queueMs: null, workerId: null },
    });
    stubFetch(res(JSON.stringify({ status: "TIMED_OUT" })));
    await expect(runpodPoll("k", BACKEND, "j")).resolves.toMatchObject({ state: "failed", reason: /^Runpod job TIMED_OUT/ });
  });
});
