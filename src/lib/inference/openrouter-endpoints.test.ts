import { describe, expect, it } from "vitest";
import { fetchEndpoints, parseEndpoints } from "@/lib/inference/openrouter-endpoints";

// A trimmed capture of GET /api/v1/models/deepseek/deepseek-v4-pro-0813/endpoints
// (2026-09-06, authenticated): DeepSeek's own host with six time-of-day
// overrides, BaseTen listed twice (two regions), Novita with a discount.
const payload = {
  data: {
    id: "deepseek/deepseek-v4-pro-0813",
    endpoints: [
      {
        tag: "deepseek",
        provider_name: "DeepSeek",
        context_length: 1048576,
        max_completion_tokens: 384000,
        quantization: "unknown",
        supported_parameters: ["max_tokens", "temperature", "top_p", "stop", "reasoning"],
        uptime_last_30m: 100,
        uptime_last_1d: 99.99,
        latency_last_30m: { p50: 1175, p75: 1445, p90: 1899, p99: 3971 },
        throughput_last_30m: { p50: 24 },
        pricing: {
          prompt: "0.00000066",
          completion: "0.00000198",
          discount: 0,
          overrides: [
            { utc_days: ["saturday", "sunday"], prompt: "0.00000066", completion: "0.00000198" },
            { utc_start: 100, utc_end: 400, prompt: "0.00000132", completion: "0.00000396" },
          ],
        },
      },
      { tag: "baseten/fp4", provider_name: "BaseTen", context_length: 1048576, max_completion_tokens: 262144, quantization: "fp4", supported_parameters: ["max_tokens", "stop"], pricing: { prompt: "0.00000132", completion: "0.00000396", discount: 0 } },
      { tag: "baseten/fp4", provider_name: "BaseTen", context_length: 1048576, pricing: { prompt: "0.00000132", completion: "0.00000396" } },
      { tag: "novita/fp8", provider_name: "Novita", context_length: 1048576, quantization: "fp8", supported_parameters: [], uptime_last_30m: null, latency_last_30m: null, pricing: { prompt: "0.0000011088", completion: "0.0000033264", discount: 0.16 } },
      { tag: "phala", pricing: { prompt: "-1", completion: "-1" } },
    ],
  },
};

describe("parseEndpoints", () => {
  const res = parseEndpoints(payload);
  if (!res.ok) throw new Error(res.error);
  const byTag = new Map(res.endpoints.map((e) => [e.tag, e]));

  it("dedupes a host listed once per region", () => {
    expect(res.endpoints.filter((e) => e.tag === "baseten/fp4")).toHaveLength(1);
  });

  it("prices the WORST time-of-day slot, in $/M", () => {
    const ds = byTag.get("deepseek");
    expect(ds?.price).toEqual({ prompt: 1.32, completion: 3.96 });
    expect(ds?.timeVarying).toBe(true);
    expect(byTag.get("baseten/fp4")?.timeVarying).toBe(false);
  });

  it("backs the discount out for the list rate, keeps the discounted price for eligibility", () => {
    const nv = byTag.get("novita/fp8");
    expect(nv?.discount).toBe(0.16);
    expect(nv?.price?.prompt).toBeCloseTo(1.1088, 6);
    expect(nv?.listWorst?.prompt).toBeCloseTo(1.32, 6);
  });

  it("carries the columns eligibility and the survey read, null when absent", () => {
    const ds = byTag.get("deepseek");
    expect(ds).toMatchObject({ slug: "deepseek", contextLength: 1048576, maxCompletionTokens: 384000, uptime1d: 99.99, latencyP50Ms: 1175, latencyP90Ms: 1899, throughputP50: 24 });
    expect(byTag.get("baseten/fp4")?.slug).toBe("baseten");
    const nv = byTag.get("novita/fp8");
    expect(nv?.uptime30m).toBeNull();
    expect(nv?.latencyP50Ms).toBeNull();
    expect(nv?.supportedParameters).toEqual([]);
  });

  it("treats OpenRouter's -1 dynamic-pricing sentinel as no price", () => {
    expect(byTag.get("phala")?.price).toBeNull();
  });

  it("refuses an unexpected shape instead of returning an empty roster", () => {
    expect(parseEndpoints({ data: {} }).ok).toBe(false);
    expect(parseEndpoints(null).ok).toBe(false);
  });
});

describe("fetchEndpoints", () => {
  it("reports a non-2xx and a thrown fetch as ok:false, never throws", async () => {
    const r404 = await fetchEndpoints("x/y", { fetchImpl: async () => new Response("nope", { status: 404 }) });
    expect(r404).toEqual({ ok: false, error: "HTTP 404" });
    const boom = await fetchEndpoints("x/y", { fetchImpl: async () => { throw new Error("ECONNRESET"); } });
    expect(boom).toEqual({ ok: false, error: "ECONNRESET" });
  });

  it("sends the key when given", async () => {
    let auth: string | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      auth = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const res = await fetchEndpoints("deepseek/deepseek-v4-pro-0813", { apiKey: "sk-test", fetchImpl });
    expect(res.ok).toBe(true);
    expect(auth).toBe("Bearer sk-test");
  });
});
