// Referential credential check — an enabled model naming a credential key that
// isn't in `credentials` is a statically-dead config (every generation throws
// "credential is not configured" at request time). A leaked test fixture
// shipped exactly this into the dev DB on 2026-08-21 and 502ed the studio.
import { describe, expect, it } from "vitest";
import {
  imageModelSchema,
  modelsMissingCredential,
  toPublicImageModel,
  type ImageCatalogConfig,
  type ImageModel,
} from "@/lib/images/image-catalog";

const model = (over: Partial<ImageModel>): ImageModel => ({
  id: "m1",
  name: "Model One",
  hintTag: "photorealistic",
  tier: "standard",
  enabled: true,
  priceMicroPerImage: 30_000,
  costMicroPerImage: 10_000,
  promptFormat: "prose",
  explicitCapable: true,
  capabilities: ["img2img"],
  backend: {
    provider: "novita",
    credential: "novita",
    checkpoint: "x.safetensors",
    params: { width: 832, height: 1216, steps: 32, guidance: 6, sampler: "DPM++ 2M Karras" },
  },
  ...over,
});

const cfg = (credentials: Record<string, string>, catalog: ImageModel[]): ImageCatalogConfig => ({
  credentials,
  catalog,
});

describe("modelsMissingCredential", () => {
  it("flags an enabled model whose credential key is absent (the leaked-fixture shape)", () => {
    expect(modelsMissingCredential(cfg({}, [model({})]))).toEqual(["m1 (→ novita)"]);
  });

  it("flags an enabled model whose credential key is present but EMPTY", () => {
    expect(modelsMissingCredential(cfg({ novita: "" }, [model({})]))).toEqual(["m1 (→ novita)"]);
  });

  it("passes when the referenced credential exists", () => {
    expect(modelsMissingCredential(cfg({ novita: "sk_x" }, [model({})]))).toEqual([]);
  });

  it("ignores DISABLED models (a parked entry may predate its key)", () => {
    expect(modelsMissingCredential(cfg({}, [model({ enabled: false })]))).toEqual([]);
  });

  it("sees a runpod row's credential like any other", () => {
    expect(modelsMissingCredential(cfg({}, [model({ backend: RUNPOD_SDXL })]))).toEqual(["m1 (→ runpod)"]);
    expect(modelsMissingCredential(cfg({ runpod: "rpa_x" }, [model({ backend: RUNPOD_SDXL })]))).toEqual([]);
  });
});

// The runpod arm of the backend union (runpod-image-generation.md §3.2): the
// loader recipe rides on the row so a render needs no roster script, and the
// families that ship diffusion-only files must name their encoder + VAE.
const RUNPOD_SDXL: ImageModel["backend"] = {
  provider: "runpod",
  credential: "runpod",
  endpointId: "ep123",
  checkpoint: "cyberrealisticPony_v180Coreshift.safetensors",
  family: "sdxl",
  clipSkip: 2,
  params: { width: 832, height: 1216, steps: 30, guidance: 5, sampler: "dpmpp_2m", scheduler: "karras" },
};

describe("imageBackendSchema (provider union)", () => {
  it("parses a runpod sdxl row and leaves a novita row untouched", () => {
    expect(imageModelSchema.safeParse(model({ backend: RUNPOD_SDXL })).success).toBe(true);
    const novita = model({});
    const parsed = imageModelSchema.safeParse(novita);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.backend).toEqual(novita.backend);
  });

  it("parses an anima row only when textEncoder + vae are present", () => {
    const anima = {
      ...RUNPOD_SDXL,
      family: "anima" as const,
      checkpoint: "realDream_animaV4.safetensors",
      params: { ...RUNPOD_SDXL.params, sampler: "euler", scheduler: "simple" as const },
    };
    expect(imageModelSchema.safeParse(model({ backend: anima })).success).toBe(false);
    expect(
      imageModelSchema.safeParse(
        model({ backend: { ...anima, textEncoder: "qwen_3_06b_base.safetensors", vae: "qwen_image_vae.safetensors" } }),
      ).success,
    ).toBe(true);
  });

  it("rejects an unknown scheduler, a missing endpoint id, and an unknown provider", () => {
    expect(imageModelSchema.safeParse(model({ backend: { ...RUNPOD_SDXL, params: { ...RUNPOD_SDXL.params, scheduler: "karas" as never } } })).success).toBe(false);
    const { endpointId: _e, ...noEndpoint } = RUNPOD_SDXL;
    void _e;
    expect(imageModelSchema.safeParse(model({ backend: noEndpoint as never })).success).toBe(false);
    expect(imageModelSchema.safeParse(model({ backend: { ...RUNPOD_SDXL, provider: "fal" as never } })).success).toBe(false);
  });

  it("the public projection leaks nothing that routes (endpoint, family, files)", () => {
    const pub = toPublicImageModel(model({ backend: RUNPOD_SDXL }));
    const leaked = ["endpointId", "family", "checkpoint", "provider", "backend", "textEncoder", "vae"].filter((k) => k in pub);
    expect(leaked).toEqual([]);
    expect(JSON.stringify(pub)).not.toMatch(/ep123|safetensors|runpod/);
  });
});
