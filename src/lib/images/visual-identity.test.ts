import { describe, expect, it } from "vitest";
import {
  composeImagePrompt,
  renderVisualIdentity,
  visualIdentityPatchSchema,
  visualIdentitySchema,
  detectBodyForm,
  detectMinorMarker,
  subjectAnchor,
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

describe("form — the open half beside the closed subject anchor", () => {
  // The anchor vocabulary is closed by the CHECKPOINT (`1girl`/`1boy`/`1person`),
  // so "what kind of being is this" cannot live there — a futa idea collapsed
  // into the concept's `gender: "female"` and every later stage wrote a plain
  // woman. `form` is the field that carries it, and booru itself tags a futa
  // exactly this way: "1girl, futanari, …".
  const futa: VisualIdentity = { ...v, form: "futanari" };

  it("renders in slot 2 — the highest-weight position the anchor does not own", () => {
    expect(renderVisualIdentity(futa, "she/her", "booru", { outfit: false })).toBe(
      "1girl, adult woman, futanari, late twenties, long wavy auburn hair, green eyes, olive skin, tall, full-hipped, scar over left eyebrow",
    );
    expect(renderVisualIdentity(futa, "she/her", "prose", { outfit: false })).toBe(
      "adult woman, futanari, late twenties, long wavy auburn hair, green eyes, olive skin, tall, full-hipped, scar over left eyebrow",
    );
  });

  it("an ordinary human emits NO empty tag — absent and blank both vanish", () => {
    const plain = renderVisualIdentity(v, "she/her", "booru", { outfit: true });
    expect(renderVisualIdentity({ ...v, form: "" }, "she/her", "booru", { outfit: true })).toBe(plain);
    expect(renderVisualIdentity({ ...v, form: "   " }, "she/her", "booru", { outfit: true })).toBe(plain);
    expect(plain).not.toContain(", ,");
  });

  it("is optional on the record and patchable in the studio; gender still is not", () => {
    expect(visualIdentitySchema.safeParse(v).success).toBe(true);
    expect(visualIdentitySchema.parse({ ...v, form: "  winged angel  " }).form).toBe("winged angel");
    expect(visualIdentityPatchSchema.safeParse({ form: "anthro fox" }).success).toBe(true);
    expect(visualIdentityPatchSchema.safeParse({ gender: "futa" }).success).toBe(false);
  });
});

describe("detectBodyForm — the recovery seam", () => {
  it("finds the marker `presence.body` names", () => {
    expect(detectBodyForm("Tall and broad, heavy chest — a futa: she has both")).toBe("futa");
    expect(detectBodyForm("soft, curvy; cock half-hard against her thigh")).toBe("cock");
    expect(detectBodyForm("white wings folded tight against her back")).toBe("wings");
  });
  it("stays silent on a baseline human body — it must never INVENT a trait", () => {
    expect(detectBodyForm("Tall, full-hipped, strong swimmer's shoulders, full breasts")).toBeNull();
    expect(detectBodyForm("soft and warm, wide hips, heavy chest under loose clothes")).toBeNull();
  });
  it("is word-bounded, so ordinary prose does not trip it", () => {
    // "detail" contains "tail", "surface" contains "fae" — both must stay null.
    expect(detectBodyForm("she remembers every detail of that surface")).toBeNull();
  });
});

describe("composeImagePrompt", () => {
  it("joins identity then scene per format; empty scene = identity alone", () => {
    expect(composeImagePrompt("a, b", "sitting, cafe", "booru")).toBe("a, b, sitting, cafe");
    expect(composeImagePrompt("An adult woman.", "Sitting at a cafe.", "prose")).toBe("An adult woman. Sitting at a cafe.");
    expect(composeImagePrompt("a, b", "  ", "booru")).toBe("a, b");
  });
});

describe("the adult floor in code (audit ST-F1 / C-L1)", () => {
  it("rejects a minor-marked age_look on the record — words and bare numbers", () => {
    for (const age of ["fifteen", "16", "age 17", "teenage", "a young girl", "high-school age", "preteen"]) {
      expect(visualIdentitySchema.safeParse({ ...v, age_look: age }).success, age).toBe(false);
    }
  });
  it("rejects a minor-marked form; a small integer in form is a limb count, not an age", () => {
    expect(visualIdentitySchema.safeParse({ ...v, form: "loli succubus" }).success).toBe(false);
    expect(visualIdentitySchema.safeParse({ ...v, form: "schoolgirl android" }).success).toBe(false);
    expect(visualIdentitySchema.safeParse({ ...v, form: "6-armed naga" }).success).toBe(true);
  });
  it("keeps every adult phrasing the blueprint actually writes", () => {
    for (const age of ["late twenties", "early 20s", "mid-thirties", "eighteen", "18", "19 or 20", "forty-ish", "ageless, adult"]) {
      expect(visualIdentitySchema.safeParse({ ...v, age_look: age }).success, age).toBe(true);
    }
    // Word-bounded: "kidney-shaped" is not "kid", "teenth" is not "teen".
    expect(detectMinorMarker("kidney-shaped birthmark, nineteenth-century look")).toBeNull();
  });
  it("the studio PATCH stays lenient — the floor bites at the merge, not the task output", () => {
    expect(visualIdentityPatchSchema.safeParse({ age_look: "fifteen" }).success).toBe(true);
    expect(visualIdentitySchema.safeParse({ ...v, age_look: "fifteen" }).success).toBe(false);
  });
});

describe("schemas", () => {
  it("the full record requires every trait; marks may be empty", () => {
    expect(visualIdentitySchema.safeParse(v).success).toBe(true);
    expect(visualIdentitySchema.safeParse({ ...v, marks: [] }).success).toBe(true);
    const { outfit: _o, ...noOutfit } = v;
    expect(visualIdentitySchema.safeParse(noOutfit).success).toBe(false);
  });
  it("accepts the whole figure as one clause — the cap is DB safety, not copy", () => {
    // The exact string that failed a live blueprint on 2026-09-07 (116 chars):
    // valid JSON, good content, and the 100-char cap sent the entire object to
    // the fallback model. A cap that rejects what the template asks for costs a
    // whole stage, not a field.
    const figure =
      "tall, broad-shouldered, strong hands, soft waist, heavy breasts, thick hips, futa — has both a cock and a vulva";
    expect(figure.length).toBeGreaterThan(100);
    expect(visualIdentitySchema.safeParse({ ...v, build: figure }).success).toBe(true);
  });
  it("a patch is any subset, and a hallucinated key is rejected", () => {
    expect(visualIdentityPatchSchema.safeParse({ hair: "silver hair" }).success).toBe(true);
    expect(visualIdentityPatchSchema.safeParse({ gender: "male" }).success).toBe(false);
    expect(visualIdentityPatchSchema.safeParse({}).success).toBe(true);
  });
});

// Audit CH-A1: the anchor a human-typed prompt gets server-side.
describe("subjectAnchor", () => {
  it("is the full subject tag when the pronouns name a gender", () => {
    expect(subjectAnchor("she/her", "booru")).toBe("1girl, adult woman");
    expect(subjectAnchor("he/him", "prose")).toBe("adult man");
    expect(subjectAnchor("they/them", "booru")).toBe("1person, androgynous, adult");
  });
  it("is only the adult floor when the gender is unknown (no count tag to fight the wand's)", () => {
    expect(subjectAnchor("", "booru")).toBe("adult");
    expect(subjectAnchor("xe/xem", "prose")).toBe("adult");
  });
});

describe("composeImagePrompt dedupe", () => {
  it("does not repeat an identity the scene already opens on", () => {
    expect(composeImagePrompt("1girl, adult woman", "1girl, adult woman, red hair", "booru")).toBe("1girl, adult woman, red hair");
    expect(composeImagePrompt("1girl, adult woman", "1GIRL, Adult Woman. red hair", "booru")).toBe("1girl, adult woman, red hair");
    expect(composeImagePrompt("1girl, adult woman", "1girl, adult woman", "booru")).toBe("1girl, adult woman");
  });
  it("strips whole tags only — 'adult' never eats the front of 'adult woman'", () => {
    expect(composeImagePrompt("adult", "adult woman, red hair", "booru")).toBe("adult, adult woman, red hair");
  });
  it("keeps a contradicting opening after the anchor (the anchor still leads)", () => {
    expect(composeImagePrompt("1girl, adult woman", "1boy, adult man, red hair", "booru")).toBe("1girl, adult woman, 1boy, adult man, red hair");
  });
});
