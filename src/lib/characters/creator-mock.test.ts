import { describe, expect, it } from "vitest";
import { suggestedAvatarPrompt } from "./creator-mock";

describe("suggestedAvatarPrompt", () => {
  // The bug this pins: `{{char}}`/`{{user}}` are a CHAT-template convention. Left in,
  // an image model describes the literal braces instead of the character.
  it("substitutes the card's placeholders out", () => {
    const prompt = suggestedAvatarPrompt({
      name: "Kessandra Vane",
      description: "{{char}} is an exiled war-mage. {{user}} meets her at dusk.",
      tags: [],
    });
    expect(prompt).not.toContain("{{char}}");
    expect(prompt).not.toContain("{{user}}");
    expect(prompt).toContain("Kessandra Vane");
  });

  it("drops the description's redundant restatement of the subject", () => {
    const prompt = suggestedAvatarPrompt({
      name: "Mack Halloran",
      description: "{{char}} is a world-weary detective in 1947 LA. He writes poems.",
      tags: [],
    });
    // "Portrait of Mack Halloran — a world-weary detective…", not "— Mack Halloran is a…"
    expect(prompt).toContain("Portrait of Mack Halloran — a world-weary detective in 1947 LA");
    // …and only the FIRST sentence is used.
    expect(prompt).not.toContain("poems");
  });

  it("survives an empty character and a regex-hostile name", () => {
    expect(suggestedAvatarPrompt({ name: "", description: "", tags: [] })).toContain(
      "Portrait of the character",
    );
    expect(() =>
      suggestedAvatarPrompt({ name: "A** (b)[c]", description: "x is y", tags: [] }),
    ).not.toThrow();
  });

  it("folds up to three tags in as mood", () => {
    const prompt = suggestedAvatarPrompt({
      name: "X",
      description: "",
      tags: ["Fantasy", "Villain", "Noir", "Ignored"],
    });
    expect(prompt).toContain("fantasy, villain, noir");
    expect(prompt).not.toContain("ignored");
  });
});
