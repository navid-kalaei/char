// A PRIVATE managed turn through the real resolveUpstream. Two halves:
//  - fake inference ON (the booted suite's mode): the request is narrowed to
//    strict zero-retention hosts before it can be sent, an empty strict set is
//    refused WITHOUT sending, a routing miss carries the private refusal;
//  - fake inference OFF (production's mode, provider call stubbed): a
//    direct-provider backend is skipped and never called, and an unreadable
//    roster refuses before any call.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fake: true,
  fakeResponse: vi.fn<(cfg: unknown, attempt: number) => Response>(),
  stream: vi.fn<(...args: unknown[]) => Promise<Response>>(),
  loadCharConfig: vi.fn(),
}));

vi.mock("@/db/index", () => ({ db: {} }));
vi.mock("@/lib/report-error", () => ({ alertPaymentAnomaly: vi.fn(), reportError: vi.fn(), reportUpstream: vi.fn() }));
vi.mock("@/lib/inference/cost-auto", () => ({ refreshModelCost: vi.fn() }));
vi.mock("@/lib/billing/fake-inference", () => ({
  isFakeInferenceEnabled: () => h.fake,
  resolveFakeConfig: (o: unknown) => o ?? {},
  fakeChatStreamResponse: (cfg: unknown, attempt: number) => h.fakeResponse(cfg, attempt),
}));
vi.mock("@/lib/inference", () => ({ streamNativeGenerate: (...a: unknown[]) => h.stream(...a) }));
vi.mock("@/lib/billing/char-catalog", () => ({
  loadCharConfig: () => h.loadCharConfig() as unknown,
  // Credential NAME → a credential on the provider of the same name; the key
  // is `<name>-key`, so a test can tell which backend was called.
  getCredentialFrom: (_cfg: unknown, name: string) => ({ name, provider: name, apiKey: `${name}-key` }),
}));

import { resolveUpstream } from "@/lib/inference/chat-inference";
import { PRIVATE_MODEL_UNAVAILABLE_MESSAGE, PRIVATE_MODEL_UNKNOWN_MESSAGE, resetZdrMemoForTests } from "@/lib/inference/private-inference";
import { PRIVATE_MODEL_UNAVAILABLE_CODE } from "@/lib/chat/private-chat";
import type { CharBackend, CharModel } from "@/lib/billing/char-catalog";
import type { OpenRouterRouting } from "@/lib/connection/providers";
import type { ConnectionSettings } from "@/lib/settings/settings-schema";

const model = (backends: Partial<CharBackend>[]): CharModel =>
  ({ id: "char-test", reasoning: false, backends: backends.map((b, i) => ({ priority: i + 1, ...b })) }) as unknown as CharModel;
const orModel = (routing: OpenRouterRouting) => model([{ credential: "openrouter", model: "deepseek/v4", routing }]);

const stream = () => new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
const routingMiss = () => new Response(JSON.stringify({ error: { message: "No endpoints found matching your data policy" } }), { status: 404 });

function turn(charModel: CharModel, privateTurn: boolean) {
  return resolveUpstream({
    userId: "u1",
    charModel,
    connection: { source: "char", model: "char-test" } as ConnectionSettings,
    messages: [{ role: "user", content: "hi" }],
    stop: [],
    effMaxTokens: 100,
    privateTurn,
  });
}

beforeEach(() => {
  h.fake = true;
  h.fakeResponse.mockReset();
  h.stream.mockReset();
  h.loadCharConfig.mockReset();
  resetZdrMemoForTests();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolveUpstream — private managed turn, fake inference", () => {
  it("sends zdr:true with `only` = the strict hosts (default fake host)", async () => {
    h.fakeResponse.mockReturnValue(stream());
    const r = await turn(orModel({ requireParameters: true }), true);
    expect(r.providerBlock).toMatchObject({ zdr: true, only: ["fake-zdr"] });
    expect(r.strictHosts?.map((x) => x.slug)).toEqual(["fake-zdr"]);
  });

  it("intersects the strict hosts with the backend's own `only` / `ignore`", async () => {
    vi.stubEnv("CHAR_FAKE_ZDR_HOSTS", "baseten/fp4,parasail,novita");
    h.fakeResponse.mockReturnValue(stream());
    const r = await turn(orModel({ only: ["baseten", "parasail"], ignore: ["parasail"] }), true);
    expect(r.providerBlock?.only).toEqual(["baseten"]);
  });

  it("no strict host inside the routing → 409 private refusal, and NOTHING is sent", async () => {
    vi.stubEnv("CHAR_FAKE_ZDR_HOSTS", "baseten");
    const r = await turn(orModel({ only: ["deepinfra"] }), true);
    expect(r.terminalError).toEqual({ code: PRIVATE_MODEL_UNAVAILABLE_CODE, message: PRIVATE_MODEL_UNAVAILABLE_MESSAGE, status: 409 });
    expect(h.fakeResponse).not.toHaveBeenCalled();
  });

  it("a routing miss on a private turn is the private refusal, not the price-ceiling copy", async () => {
    h.fakeResponse.mockReturnValue(routingMiss());
    const r = await turn(orModel({}), true);
    expect(r.terminalError?.code).toBe(PRIVATE_MODEL_UNAVAILABLE_CODE);
    expect(r.terminalError?.status).toBe(409);
  });

  it("a normal turn is untouched: no zdr, no narrowing, routing miss stays routing_unavailable", async () => {
    h.fakeResponse.mockReturnValue(stream());
    const ok = await turn(orModel({ requireParameters: true }), false);
    expect(ok.providerBlock).not.toHaveProperty("zdr");
    expect(ok.providerBlock).not.toHaveProperty("only");
    expect(ok.strictHosts).toBeNull();
    h.fakeResponse.mockReturnValue(routingMiss());
    const miss = await turn(orModel({}), false);
    expect(miss.terminalError?.code).toBe("routing_unavailable");
  });
});

describe("resolveUpstream — private managed turn, REAL inference path (provider call stubbed)", () => {
  const strictRow = (model_id: string) => ({
    model_id,
    tag: "baseten",
    provider_name: "Baseten",
    supported_parameters: ["temperature", "top_p", "max_tokens", "stop"],
    safety_retention: false,
  });

  beforeEach(() => {
    h.fake = false;
    h.loadCharConfig.mockResolvedValue({ catalog: [], credentials: {} });
  });

  it("skips a direct-provider backend — it is never called — and serves on the OpenRouter one", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ data: [strictRow("direct/model"), strictRow("or/model")] })));
    h.stream.mockResolvedValue(stream());
    const r = await turn(
      model([
        { credential: "openai", model: "direct/model" }, // primary, NOT OpenRouter
        { credential: "openrouter", model: "or/model" },
      ]),
      true,
    );
    expect(r.upstream).not.toBeNull();
    expect(h.stream).toHaveBeenCalledTimes(1);
    expect(h.stream.mock.calls[0]?.[2]).toBe("openrouter-key"); // the OpenRouter credential, never openai's
    expect(h.stream.mock.calls[0]?.[4]).toMatchObject({ managed: true, zdrOnly: ["baseten"] });
    expect(r.servedBackend?.model).toBe("or/model");
  });

  it("an unreadable roster refuses BEFORE any call, with the 'couldn't confirm' copy", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("ECONNRESET")));
    const r = await turn(model([{ credential: "openrouter", model: "or/model" }]), true);
    expect(r.terminalError).toEqual({ code: PRIVATE_MODEL_UNAVAILABLE_CODE, message: PRIVATE_MODEL_UNKNOWN_MESSAGE, status: 409 });
    expect(h.stream).not.toHaveBeenCalled();
  });
});
