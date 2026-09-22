// `data.extensions.desire` reaches the model as DATA — a labelled block in the
// stable head beside description/personality — never only as prose the
// personality paragraph may or may not carry. This is the guard that the block
// exists, is templated, sits on the stable (cache-prefix) side, and is absent
// when the card has no desire.
import { describe, expect, it } from "vitest";
import { compose, type ComposeArgs } from "@/lib/prompts/prompt-composer";
import { computeContextBudget } from "@/lib/prompts/context-budget";
import { DEFAULT_SETTINGS } from "@/lib/settings/settings-schema";
import type { Character } from "@/lib/characters/characters";
import type { ChatMessage } from "@/lib/chat/chats";

const budget = computeContextBudget({
  contextWindow: 200000,
  maxOutput: 200000,
  targetReply: 512,
  reasoningReserveMultiplier: 1,
  exactTokenizer: false,
});

const base = {
  id: "c1",
  cardId: "s1",
  name: "Diana",
  description: "A married accountant stuck in an elevator.",
  personality: "Breathy, direct, nervous.",
  shortDescription: "",
  summary: { text: "", chips: [] },
  alternateGreetings: [],
  tags: [],
} as unknown as Character;

const history: ChatMessage[] = [{ id: "m0", role: "user", content: "Hi." } as ChatMessage];

const args = (character: Character): ComposeArgs => ({
  character,
  persona: null,
  userName: "Nav",
  settings: { ...DEFAULT_SETTINGS },
  lorebooks: [],
  history,
  summary: "",
  budget,
});

describe("the desire block in the composed prompt", () => {
  it("states Into / Not into as a labelled card block in the stable head, templated", () => {
    const out = compose(
      args({
        ...base,
        desire: {
          kinks: ["confined spaces", "stranger sex"],
          turnOns: ["being cornered by {{user}}"],
          turnOffs: ["being called by her husband's name", "cruelty"],
        },
      }),
    );
    const stable = out.messages[0]?.content ?? "";
    expect(out.annotated[0]?.source).toBe("system(stable)");
    expect(stable).toContain("Diana's desires");
    expect(stable).toContain("Into: confined spaces; stranger sex; being cornered by Nav.");
    expect(stable).toContain("Not into (limits, never crossed): being called by her husband's name; cruelty.");
    expect(stable).not.toContain("{{user}}");
    // Ordered with the other card blocks: after the personality, before the scenario seat.
    expect(stable.indexOf("Diana's personality")).toBeLessThan(stable.indexOf("Diana's desires"));
  });

  it("emits nothing for a card without a desire block, or with empty lists", () => {
    for (const c of [base, { ...base, desire: { kinks: [], turnOns: [], turnOffs: [] } }]) {
      const all = compose(args(c)).messages.map((m) => m.content).join("\n");
      expect(all).not.toContain("desires");
      expect(all).not.toContain("Into:");
    }
  });
});
