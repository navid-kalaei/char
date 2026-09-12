// Audit §5 Layer-0 cache-prefix guard (C1/F6). Two consecutive turns of the same
// chat — a lorebook entry fires on turn 2 and the running summary refreshes in
// between — must leave the STABLE-PREFIX head system message byte-identical, or
// provider-side prefix caching is invalidated from byte 0 on every turn. This is
// the regression test for the composer's stable/volatile split; it fails against
// the pre-split composer by design (one mutating head message).
import { describe, expect, it } from "vitest";

import { compose, type ComposeArgs } from "@/lib/prompts/prompt-composer";
import { computeContextBudget, type ContextBudget } from "@/lib/prompts/context-budget";
import { PRECEDENCE_PREAMBLE, buildStyleGuard } from "@/lib/prompts/composer";
import { DEFAULT_SETTINGS } from "@/lib/settings/settings-schema";
import { PERSONA_POSITION, PERSONA_ROLE, type Persona } from "@/lib/personas/persona-types";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "@/lib/lorebooks/lorebook-types";
import type { Character } from "@/lib/characters/characters";
import type { ChatMessage } from "@/lib/chat/chats";

// Roomy window: shrink-to-fit / degradation must never fire, so any prefix
// difference below is the composer's ordering, not budget pressure.
const BIG: ContextBudget = computeContextBudget({
  contextWindow: 200000,
  maxOutput: 200000,
  targetReply: 512,
  reasoningReserveMultiplier: 1,
  exactTokenizer: false,
});

const character = {
  id: "c1",
  cardId: "s1",
  name: "Mara",
  description: "A guide with a lantern and a long memory.",
  shortDescription: "",
  summary: { text: "", chips: [] },
  alternateGreetings: [],
  messageExample: "Mara: Hi.\nUser: Hi.",
} as unknown as Character;

const persona: Persona = {
  id: "p1",
  name: "Alex",
  description: "A traveller from the coast.",
  title: "",
  position: PERSONA_POSITION.IN_PROMPT,
  depth: 1,
  role: PERSONA_ROLE.SYSTEM,
  lorebook: "",
  avatarPath: null,
  createdAt: 0,
  updatedAt: 0,
};

const dragonEntry: LorebookEntry = {
  id: "e-dragon",
  title: "The dragon",
  keys: ["dragon"],
  secondaryKeys: [],
  selectiveLogic: SELECTIVE_LOGIC.AND_ANY,
  useProbability: false,
  probability: 100,
  content: "The dragon Vhessk sleeps under the mountain.",
  constant: false,
  priority: 100,
  position: ENTRY_POSITION.BEFORE_CHAR,
  depth: 2,
  scanDepth: 4,
  enabled: true,
  caseInsensitive: true,
  matchWholeWord: true,
  createdAt: 0,
  updatedAt: 0,
};

const lorebook: Lorebook = {
  id: "book",
  name: "book",
  description: "",
  globallyEnabled: true,
  characterRefs: [],
  entries: [dragonEntry],
  createdAt: 0,
  updatedAt: 0,
};

const turn = (i: number, content: string): ChatMessage =>
  ({ id: `m${i}`, role: i % 2 ? "character" : "user", content }) as ChatMessage;

const historyTurn1: ChatMessage[] = [
  turn(0, "We walk into the tavern."),
  turn(1, "Mara nods at the innkeeper."),
  turn(2, "What do you know about this town?"),
  turn(3, "More than most, less than I'd like."),
];

// Turn 2 of the fixture chat: two more turns, the newest mentions the dragon
// (fires the lorebook entry), and the summariser refreshed in between.
const historyTurn2: ChatMessage[] = [
  ...historyTurn1,
  turn(4, "Tell me about the dragon in the mountain."),
  turn(5, "Mara lowers her voice."),
];

const args = (over: Partial<ComposeArgs>): ComposeArgs => ({
  character,
  persona,
  userName: persona.name,
  settings: { ...DEFAULT_SETTINGS },
  lorebooks: [lorebook],
  history: historyTurn1,
  summary: "",
  budget: BIG,
  ...over,
});

describe("cache-prefix guard (audit §5 layer 0)", () => {
  const t1 = compose(args({}));
  const t2 = compose(
    args({
      history: historyTurn2,
      summary: "Alex asked Mara about the town; she hinted she knows its secrets.",
      summarisedThrough: 2,
    })
  );

  it("keeps the stable-prefix head message byte-identical across consecutive turns", () => {
    expect(t2.messages[0]?.content).toBe(t1.messages[0]?.content);
  });

  it("emits the stable prefix and the volatile head as two system messages", () => {
    expect(t1.annotated[0]?.source).toBe("system(stable)");
    expect(t1.annotated[1]?.source).toBe("system(volatile)");
    expect(t1.messages[0]?.role).toBe("system");
    expect(t1.messages[1]?.role).toBe("system");
  });

  it("keeps the fired lorebook entry and the summary OUT of the stable prefix", () => {
    const stable = t2.messages[0]?.content ?? "";
    const volatile = t2.messages[1]?.content ?? "";
    expect(t2.triggeredEntries.map((e) => e.id)).toContain("e-dragon");
    expect(volatile).toContain(dragonEntry.content);
    expect(volatile).toContain("she hinted she knows its secrets");
    expect(stable).not.toContain(dragonEntry.content);
    expect(stable).not.toContain("she hinted she knows its secrets");
  });

  it("keeps the card/persona blocks in the stable prefix and the style guard last in the volatile head", () => {
    const stable = t2.messages[0]?.content ?? "";
    const volatile = t2.messages[1]?.content ?? "";
    expect(stable).toContain(PRECEDENCE_PREAMBLE);
    expect(stable).toContain(character.description);
    expect(stable).toContain(persona.description);
    expect(stable).toContain("Example dialogue");
    // The fixture composes without `reservedReplyTokens`, i.e. the 0 = model-max
    // sentinel — the guard's length rule follows the same input here as in a turn.
    const style = buildStyleGuard("Mara", "Alex", 0);
    expect(volatile.endsWith(style)).toBe(true);
  });

  it("does not fire the entry or carry a summary on turn 1 (fixture sanity)", () => {
    expect(t1.triggeredEntries).toHaveLength(0);
    const all = t1.messages.map((m) => m.content).join("\n");
    expect(all).not.toContain(dragonEntry.content);
  });
});
