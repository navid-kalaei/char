import { describe, expect, it } from "vitest";
import {
  composeImagePrompt,
  renderVisualIdentity,
  visualIdentityPatchSchema,
  visualIdentitySchema,
  type VisualIdentity,
} from "@/lib/images/visual-identity";

const v: VisualIdentity = {
  age_look: "late twenties",
  hair: "long wavy auburn hair",
  eyes: "green eyes",
  skin: "olive skin",
  build: "tall, full-hipped",
  marks: ["scar over left eyebrow"],
  outfit: "black leather jacket",
};

describe("renderVisualIdentity", () => {
  it("booru: subject tag first, then every trait as a tag, outfit last when asked", () => {
    expect(renderVisualIdentity(v, "she/her", "booru", { outfit: true })).toBe(
      "1girl, adult woman, late twenties, long wavy auburn hair, green eyes, olive skin, tall, full-hipped, scar over left eyebrow, black leather jacket",
    );
    expect(renderVisualIdentity(v, "she/her", "booru", { outfit: false })).not.toContain("jacket");
  });
  it("prose: opens on the bare subject tag (audit I3), no booru count, 'wearing' cue", () => {
    const p = renderVisualIdentity(v, "he/him", "prose", { outfit: true });
    expect(p.startsWith("adult man, late twenties, long wavy auburn hair")).toBe(true);
    expect(p.endsWith("wearing black leather jacket")).toBe(true);
    expect(p).not.toContain("1boy");
  });
  it("empty marks render nothing extra", () => {
    const p = renderVisualIdentity({ ...v, marks: [] }, "they/them", "prose", { outfit: false });
    expect(p).toBe("androgynous adult, late twenties, long wavy auburn hair, green eyes, olive skin, tall, full-hipped");
  });
});

describe("composeImagePrompt", () => {
  it("joins identity then scene per format; empty scene = identity alone", () => {
    expect(composeImagePrompt("a, b", "sitting, cafe", "booru")).toBe("a, b, sitting, cafe");
    expect(composeImagePrompt("An adult woman.", "Sitting at a cafe.", "prose")).toBe("An adult woman. Sitting at a cafe.");
    expect(composeImagePrompt("a, b", "  ", "booru")).toBe("a, b");
  });
});

describe("schemas", () => {
  it("the full record requires every trait; marks may be empty", () => {
    expect(visualIdentitySchema.safeParse(v).success).toBe(true);
    expect(visualIdentitySchema.safeParse({ ...v, marks: [] }).success).toBe(true);
    const { outfit: _o, ...noOutfit } = v;
    expect(visualIdentitySchema.safeParse(noOutfit).success).toBe(false);
  });
  it("a patch is any subset, and a hallucinated key is rejected", () => {
    expect(visualIdentityPatchSchema.safeParse({ hair: "silver hair" }).success).toBe(true);
    expect(visualIdentityPatchSchema.safeParse({ gender: "male" }).success).toBe(false);
    expect(visualIdentityPatchSchema.safeParse({}).success).toBe(true);
  });
});
