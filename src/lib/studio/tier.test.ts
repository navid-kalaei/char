import { describe, expect, it } from "vitest";
import { modelsForTier } from "./tier";

const m = (id: string, tier: "standard" | "ultra") => ({ id, tier });

describe("modelsForTier", () => {
  it("returns the tier's models when the tier has any", () => {
    const all = [m("a", "ultra"), m("b", "standard"), m("c", "ultra")];
    expect(modelsForTier(all, "ultra").map((x) => x.id)).toEqual(["a", "c"]);
    expect(modelsForTier(all, "standard").map((x) => x.id)).toEqual(["b"]);
  });

  it("falls back to EVERY enabled model when the tier is empty (the 2026-09-03 Runpod roster: all ultra, users default to standard)", () => {
    const all = [m("realistic-v2", "ultra"), m("anime-soft-v2", "ultra")];
    expect(modelsForTier(all, "standard").map((x) => x.id)).toEqual(["realistic-v2", "anime-soft-v2"]);
  });

  it("is empty only when nothing is enabled", () => {
    expect(modelsForTier([], "standard")).toEqual([]);
  });

  it("keeps catalog order (the first model is the deterministic default)", () => {
    const all = [m("z", "ultra"), m("a", "ultra")];
    expect(modelsForTier(all, "standard")[0]?.id).toBe("z");
  });
});
