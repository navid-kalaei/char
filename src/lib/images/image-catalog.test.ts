// Referential credential check — an enabled model naming a credential key that
// isn't in `credentials` is a statically-dead config (every generation throws
// "credential is not configured" at request time). A leaked test fixture
// shipped exactly this into the dev DB on 2026-08-21 and 502ed the studio.
import { describe, expect, it } from "vitest";
import {
  modelsMissingCredential,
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
});
