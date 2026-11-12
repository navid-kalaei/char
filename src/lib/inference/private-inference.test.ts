// Which managed models may serve a PRIVATE chat turn: a strict-ZDR host must
// remain inside an OpenRouter backend's effective routing, and an unreadable
// roster makes nothing eligible (fail closed).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/index", () => ({ db: {} }));
const { reportError, loadCharConfig } = vi.hoisted(() => ({ reportError: vi.fn(), loadCharConfig: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError, reportUpstream: vi.fn() }));
vi.mock("@/lib/billing/char-catalog", () => ({
  loadCharConfig: () => loadCharConfig() as unknown,
  getCredentialFrom: (_cfg: unknown, name: string) => ({ name, provider: name, apiKey: "k" }),
}));

import { parseZdrEndpoints } from "@/lib/inference/openrouter-endpoints";
import { privateEligibleWith } from "@/lib/inference/routing-policy";
import {
  checkPrivateServedHost,
  loadZdrIndex,
  privateEligibilityMap,
  resetZdrMemoForTests,
} from "@/lib/inference/private-inference";
import type { CharModel } from "@/lib/billing/char-catalog";

const ALL_CHAT_PARAMS = ["temperature", "top_p", "max_tokens", "stop"];
const row = (model_id: string, tag: string, safety_retention: boolean | "omit" = false) => ({
  model_id,
  tag,
  provider_name: tag,
  context_length: 131072,
  supported_parameters: ALL_CHAT_PARAMS,
  pricing: { prompt: "0.0000005", completion: "0.000002", discount: 0 },
  ...(safety_retention === "omit" ? {} : { safety_retention }),
});

describe("parseZdrEndpoints", () => {
  it("keeps only strict-ZDR rows (safety_retention === false), grouped by model", () => {
    const res = parseZdrEndpoints({
      data: [
        row("deepseek/v4", "baseten/fp4"),
        row("deepseek/v4", "google-vertex", true), // safety retention — may keep prompts
        row("deepseek/v4", "novita/fp8", "omit"), // field missing — not proven strict
        row("z-ai/glm", "sambanova"),
        { garbage: true },
      ],
    });
    if (!res.ok) throw new Error(res.error);
    expect(res.byModel.get("deepseek/v4")?.map((h) => h.tag)).toEqual(["baseten/fp4"]);
    expect(res.byModel.get("z-ai/glm")?.map((h) => h.tag)).toEqual(["sambanova"]);
  });

  it("drops a provider that also has a RETAINING endpoint for the model (`only` names providers, not endpoints)", () => {
    const res = parseZdrEndpoints({
      data: [row("deepseek/v4", "google-vertex/us"), row("deepseek/v4", "google-vertex/global", true), row("deepseek/v4", "baseten")],
    });
    if (!res.ok) throw new Error(res.error);
    expect(res.byModel.get("deepseek/v4")?.map((h) => h.tag)).toEqual(["baseten"]);
  });

  it("an unexpected payload is an error, not an empty roster", () => {
    expect(parseZdrEndpoints({ nope: 1 }).ok).toBe(false);
  });
});

describe("privateEligibleWith", () => {
  const zdr = new Map([["deepseek/v4", parseHosts([row("deepseek/v4", "baseten/fp4")])]]);
  const isOR = () => true;

  it("eligible when a ZDR host is inside the backend's routing", () => {
    expect(privateEligibleWith({ backends: [{ model: "deepseek/v4", routing: { requireParameters: true } }] }, zdr, isOR)).toBe(true);
  });

  it("NOT eligible when the routing excludes every ZDR host (ignore / only)", () => {
    expect(privateEligibleWith({ backends: [{ model: "deepseek/v4", routing: { ignore: ["baseten"] } }] }, zdr, isOR)).toBe(false);
    expect(privateEligibleWith({ backends: [{ model: "deepseek/v4", routing: { only: ["parasail"] } }] }, zdr, isOR)).toBe(false);
  });

  it("NOT eligible when the backend is not on OpenRouter, or the model has no ZDR host", () => {
    expect(privateEligibleWith({ backends: [{ model: "deepseek/v4" }] }, zdr, () => false)).toBe(false);
    expect(privateEligibleWith({ backends: [{ model: "other/model" }] }, zdr, isOR)).toBe(false);
  });

  it("FAILS CLOSED when the roster could not be loaded", () => {
    expect(privateEligibleWith({ backends: [{ model: "deepseek/v4" }] }, null, isOR)).toBe(false);
  });
});

describe("loadZdrIndex", () => {
  it("returns null (→ ineligible) on a network error or a non-200", async () => {
    expect(await loadZdrIndex(() => Promise.reject(new Error("ECONNRESET")))).toBeNull();
    expect(await loadZdrIndex(() => Promise.resolve(new Response("down", { status: 503 })))).toBeNull();
  });

  it("parses a good response", async () => {
    const idx = await loadZdrIndex(() => Promise.resolve(Response.json({ data: [row("deepseek/v4", "baseten/fp4")] })));
    expect(idx?.get("deepseek/v4")?.length).toBe(1);
  });
});

describe("privateEligibilityMap under fake inference", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const model = (id: string, routing = {}) =>
    ({ id, backends: [{ credential: "or", model: "deepseek/v4", priority: 1, routing }] }) as unknown as CharModel;

  it("is deterministic without the network: eligible unless forced ineligible", async () => {
    vi.stubEnv("CHAR_FAKE_INFERENCE", "1");
    vi.stubEnv("CHAR_FAKE_ZDR_INELIGIBLE", "char-b, char-c");
    const map = await privateEligibilityMap([model("char-a"), model("char-b")]);
    expect(map.get("char-a")).toBe("eligible");
    expect(map.get("char-b")).toBe("ineligible");
  });

  it("agrees with the turn's call-time narrowing: a pin that excludes every fake strict host is ineligible", async () => {
    vi.stubEnv("CHAR_FAKE_INFERENCE", "1");
    vi.stubEnv("CHAR_FAKE_ZDR_HOSTS", "baseten/fp4");
    const map = await privateEligibilityMap([model("pinned-out", { only: ["deepinfra"] }), model("pinned-in", { only: ["baseten"] })]);
    expect(map.get("pinned-out")).toBe("ineligible");
    expect(map.get("pinned-in")).toBe("eligible");
  });
});

function parseHosts(rows: unknown[]) {
  const res = parseZdrEndpoints({ data: rows });
  if (!res.ok) throw new Error(res.error);
  return [...res.byModel.values()].flat();
}

describe("checkPrivateServedHost — who actually served", () => {
  afterEach(() => {
    reportError.mockReset();
    vi.restoreAllMocks();
  });
  const strict = [{ slug: "sail-research", providerName: "Sail Research" }, { slug: "baseten", providerName: "Baseten" }];
  const args = { model: "char-deep", backendModel: "deepseek/v4", chatId: "c1" };

  it("alerts (metadata only) when the served host is outside the strict set", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(checkPrivateServedHost({ ...args, servedHost: "Together", strictHosts: strict })).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]?.[2]).toMatchObject({ host: "Together", model: "char-deep", chatId: "c1" });
    expect(log).toHaveBeenCalled();
  });

  it("matches OpenRouter's served NAME against slug or provider name", () => {
    expect(checkPrivateServedHost({ ...args, servedHost: "Sail Research", strictHosts: strict })).toBe(false);
    expect(checkPrivateServedHost({ ...args, servedHost: "BaseTen", strictHosts: strict })).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("no claim without a served host, or on a non-private turn (strictHosts null)", () => {
    expect(checkPrivateServedHost({ ...args, servedHost: null, strictHosts: strict })).toBe(false);
    expect(checkPrivateServedHost({ ...args, servedHost: "Together", strictHosts: null })).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("privateEligibilityMap — the REAL roster path (fetch stubbed)", () => {
  const catalogModel = (id: string, backendModel: string, credential = "openrouter") =>
    ({ id, backends: [{ credential, model: backendModel, priority: 1, routing: {} }] }) as unknown as CharModel;
  const models = [catalogModel("char-zdr", "deepseek/v4"), catalogModel("char-none", "other/model"), catalogModel("char-direct", "deepseek/v4", "openai")];

  beforeEach(() => {
    vi.stubEnv("CHAR_FAKE_INFERENCE", "");
    resetZdrMemoForTests();
    loadCharConfig.mockResolvedValue({ catalog: models, credentials: {} });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("a loaded roster: eligible / ineligible per model (a non-OpenRouter backend never counts)", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ data: [row("deepseek/v4", "baseten/fp4")] })));
    const map = await privateEligibilityMap();
    expect(Object.fromEntries(map)).toEqual({ "char-zdr": "eligible", "char-none": "ineligible", "char-direct": "ineligible" });
  });

  it("an HTTP failure is `unknown` for every model — not `ineligible`", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("bad gateway", { status: 502 })));
    expect(new Set((await privateEligibilityMap()).values())).toEqual(new Set(["unknown"]));
  });

  it("a malformed body is `unknown` too", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ endpoints: "nope" })));
    expect(new Set((await privateEligibilityMap()).values())).toEqual(new Set(["unknown"]));
  });

  it("an unloadable catalog is `unknown`", async () => {
    loadCharConfig.mockRejectedValue(new Error("db down"));
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ data: [row("deepseek/v4", "baseten/fp4")] })));
    expect(Object.fromEntries(await privateEligibilityMap(models))).toEqual({
      "char-zdr": "unknown",
      "char-none": "unknown",
      "char-direct": "unknown",
    });
  });
});
