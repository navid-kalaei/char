// The /characters info modal shows Into / Not into from `peek.desire`. The
// builder must carry it, and the wire schema must keep it: every grid page
// after the first is parsed through CharacterPeekDataSchema, and zod strips an
// undeclared key silently — the modal would lose the rows on "Show more" only.
import { describe, expect, it } from "vitest";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import { CharacterPeekDataSchema } from "@/lib/characters/library-card";
import type { Character } from "@/lib/characters/characters";

const base = {
  id: "c1",
  name: "Diana",
  avatarPath: "/a.png",
  description: "{{char}} meets {{user}}.",
  summary: { blurb: "", traits: [] },
  tags: [],
} as unknown as Character;

const desire = { kinks: ["confined spaces"], turnOns: ["praise"], turnOffs: ["cruelty"] };

describe("buildCharacterPeek desire", () => {
  it("carries desire and survives the wire schema", () => {
    const peek = buildCharacterPeek({ ...base, desire }, "Nav", { saved: true, href: "/x" });
    expect(peek.desire).toEqual(desire);
    expect(peek.description).toBe("Diana meets Nav.");
    const parsed = CharacterPeekDataSchema.safeParse(JSON.parse(JSON.stringify(peek)));
    expect(parsed.success && parsed.data.desire).toEqual(desire);
  });

  it("omits the key when the card has no desire", () => {
    const peek = buildCharacterPeek(base, "Nav", { saved: true, href: "/x" });
    expect("desire" in peek).toBe(false);
    expect(CharacterPeekDataSchema.safeParse(peek).success).toBe(true);
  });
});
