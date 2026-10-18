// The CSAM provider adapters (csam-provider.ts). The PhotoDNA half runs against
// a STUBBED fetch — the wire shape it asserts is the one the module header
// cites; the live credential proves it (scripts/photodna-preflight.mjs). The
// fake half proves the magic marker survives sharp.
import sharp from "@/lib/images/sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CsamProviderError,
  csamProvider,
  csamProviderConfigProblems,
  csamProviderName,
  fakeCsamFixturePng,
  photoDnaProbeImage,
  PHOTODNA_DEFAULT_MATCH_URL,
} from "@/lib/images/csam-provider";

const KEY = "0123456789abcdef0123456789abcdef";

function usePhotoDna(): void {
  vi.stubEnv("CHAR_CSAM_PROVIDER", "photodna");
  vi.stubEnv("PHOTODNA_SUBSCRIPTION_KEY", KEY);
  vi.stubEnv("PHOTODNA_MATCH_URL", "");
}

type FetchArgs = Parameters<typeof fetch>;
function stubFetch(impl: (...args: FetchArgs) => Promise<unknown>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}
const reply = (status: number, body: unknown) => ({ status, json: async () => body });

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "resolved";
  } catch (err) {
    return err instanceof CsamProviderError ? err.kind : "other";
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("provider selection (CHAR_CSAM_PROVIDER)", () => {
  it("blank is a misconfig, named", () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "");
    expect(csamProviderConfigProblems().join()).toMatch(/CHAR_CSAM_PROVIDER is REQUIRED/);
    expect(csamProviderName()).toBe("unconfigured");
    expect(() => csamProvider()).toThrow(CsamProviderError);
  });

  it("an unknown name is a misconfig", () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "thorn");
    expect(csamProviderConfigProblems().join()).toMatch(/not a provider/);
  });

  it("photodna without a key is a misconfig; with one it is fine", () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "photodna");
    vi.stubEnv("PHOTODNA_SUBSCRIPTION_KEY", "");
    expect(csamProviderConfigProblems().join()).toMatch(/PHOTODNA_SUBSCRIPTION_KEY is REQUIRED/);
    usePhotoDna();
    expect(csamProviderConfigProblems()).toEqual([]);
    expect(csamProviderName()).toBe("photodna");
  });

  it("photodna refuses a non-https Match URL", () => {
    usePhotoDna();
    vi.stubEnv("PHOTODNA_MATCH_URL", "http://api.microsoftmoderator.com/photodna/v1.0/Match");
    expect(csamProviderConfigProblems().join()).toMatch(/must be an https URL/);
  });

  it("fake is refused under NODE_ENV=production (the CHAR_FAKE_* containment)", () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "fake");
    vi.stubEnv("NODE_ENV", "production");
    expect(csamProviderConfigProblems().join()).toMatch(/refused under NODE_ENV=production/);
    vi.stubEnv("NODE_ENV", "test");
    expect(csamProviderConfigProblems()).toEqual([]);
    expect(csamProvider().name).toBe("fake");
  });
});

describe("PhotoDNA adapter — the documented wire shape", () => {
  it("POSTs the probe JPEG with the subscription-key header to the default Match URL", async () => {
    usePhotoDna();
    const fetchMock = stubFetch(async () => reply(200, { Status: { Code: 3000 }, IsMatch: false }));
    const verdict = await csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal);
    expect(verdict).toEqual({ verdict: "clear" });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(PHOTODNA_DEFAULT_MATCH_URL);
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Ocp-Apim-Subscription-Key"]).toBe(KEY);
    expect(headers["Content-Type"]).toBe("image/jpeg");
    const sent = init?.body as Uint8Array;
    expect((await sharp(sent).metadata()).format).toBe("jpeg");
  });

  it("IsMatch=true is a match carrying the TrackingId", async () => {
    usePhotoDna();
    stubFetch(async () => reply(200, { Status: { Code: 3000, Description: "OK" }, IsMatch: true, TrackingId: "WUS_abc" }));
    await expect(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal)).resolves.toEqual({
      verdict: "match",
      providerRef: "WUS_abc",
    });
  });

  it("401/403 (the key) and 400/404 (our request) are MISCONFIG, never 'down'", async () => {
    usePhotoDna();
    for (const status of [401, 403, 400, 404, 415]) {
      stubFetch(async () => reply(status, {}));
      expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal))).toBe(
        "misconfig",
      );
    }
  });

  it("429/5xx and a transport failure are INFRA", async () => {
    usePhotoDna();
    for (const status of [429, 500, 502, 503]) {
      stubFetch(async () => reply(status, {}));
      expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal))).toBe("infra");
    }
    stubFetch(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal))).toBe("infra");
  });

  it("the abort signal is forwarded, and an abort is INFRA (the timeout path)", async () => {
    usePhotoDna();
    stubFetch(async (_url, init) => {
      const err = new Error("This operation was aborted");
      err.name = "AbortError";
      if (init?.signal?.aborted) throw err;
      return reply(200, { Status: { Code: 3000 }, IsMatch: false });
    });
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), ctrl.signal))).toBe("infra");
  });

  it("a non-3000 Status and an unrecognised body are MISCONFIG (fail closed)", async () => {
    usePhotoDna();
    stubFetch(async () => reply(200, { Status: { Code: 3208, Description: "pixel size" }, IsMatch: false }));
    expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal))).toBe("misconfig");
    stubFetch(async () => reply(200, { ok: true }));
    expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal))).toBe("misconfig");
    stubFetch(async () => ({ status: 200, json: async () => { throw new SyntaxError("not json"); } }));
    expect(await kindOf(csamProvider().match(await fakeCsamFixturePng(null), new AbortController().signal))).toBe("misconfig");
  });

  it("the probe stays inside PhotoDNA's envelope: ≥160 px edges, ≤1024 px, JPEG", async () => {
    const tiny = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#123456" } }).png().toBuffer();
    const t = await sharp(await photoDnaProbeImage(tiny)).metadata();
    expect(Math.min(t.width ?? 0, t.height ?? 0)).toBeGreaterThanOrEqual(160);
    const big = await sharp({ create: { width: 2048, height: 1024, channels: 3, background: "#654321" } }).png().toBuffer();
    const b = await sharp(await photoDnaProbeImage(big)).metadata();
    expect([b.format, b.width, b.height]).toEqual(["jpeg", 1024, 512]);
  });
});

describe("fake adapter — the magic marker", () => {
  it("a plain image clears; each marker drives its branch; the marker survives a sharp re-encode", async () => {
    vi.stubEnv("CHAR_CSAM_PROVIDER", "fake");
    const p = csamProvider();
    const sig = new AbortController().signal;
    await expect(p.match(await fakeCsamFixturePng(null), sig)).resolves.toEqual({ verdict: "clear" });
    const reencoded = await sharp(await fakeCsamFixturePng("match")).png({ compressionLevel: 9 }).toBuffer();
    await expect(p.match(reencoded, sig)).resolves.toMatchObject({ verdict: "match" });
    expect(await kindOf(p.match(await fakeCsamFixturePng("infra"), sig))).toBe("infra");
    expect(await kindOf(p.match(await fakeCsamFixturePng("misconfig"), sig))).toBe("misconfig");
  });
});
