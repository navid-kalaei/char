import { describe, expect, it } from "vitest";

import { buildStopStrings, cleanResponse } from "@/lib/inference/response-cleaner";

// `cleanResponse` runs several ST-parity passes; these tests pin the two
// provider-coupled behaviours item #7 centralized: EOT-token truncation (now a
// family, truncated at the EARLIEST occurrence — NOT a global replace) and the
// named MAX_STOP_STRINGS cap.
describe("cleanResponse — EOT tokens", () => {
  // Bare opts: no stop-strings/name-stripping/sentence-trim so we isolate step 6.
  const clean = (text: string) => cleanResponse(text, { charName: "", userName: "" });

  it("truncates at each EOT token family individually", () => {
    for (const tok of ["<|endoftext|>", "</s>", "<|eot_id|>", "<end_of_turn>", "<|im_end|>"]) {
      expect(clean(`keep this${tok}drop this`)).toBe("keep this");
    }
  });

  it("truncates at the EARLIEST token when several are present", () => {
    // `<|im_end|>` appears first, `</s>` later — cut at the earliest, drop the rest.
    expect(clean("hello <|im_end|> middle </s> tail")).toBe("hello");
    // Reverse the order in the text: whichever is earliest wins, not a fixed list order.
    expect(clean("hello </s> middle <|im_end|> tail")).toBe("hello");
  });

  it("keeps content before the token and drops everything after (truncate-at-first)", () => {
    // A second occurrence deeper in the text is irrelevant — we cut at the first.
    expect(clean("alpha<|endoftext|>beta<|endoftext|>gamma")).toBe("alpha");
  });

  it("leaves text untouched when no EOT token is present", () => {
    expect(clean("a normal reply with <not-a-token> in it")).toBe("a normal reply with <not-a-token> in it");
  });
});

describe("cleanResponse — orphan reasoning close tag", () => {
  const clean = (text: string) => cleanResponse(text, { charName: "", userName: "" });

  it("drops a leading `</think>` / `</mm:think>` a host leaves when it splits reasoning out", () => {
    // DeepInfra serving minimax-m3: 7/16 replies began with `</mm:think>` (2026-10-25).
    expect(clean("</mm:think>Greer laughs softly.")).toBe("Greer laughs softly.");
    expect(clean("  </think>\n\n*She smiles.*")).toBe("*She smiles.*");
  });

  it("leaves the tag alone anywhere but the very start", () => {
    expect(clean("She wrote </think> on the board.")).toBe("She wrote </think> on the board.");
  });
});

describe("buildStopStrings — MAX_STOP_STRINGS cap", () => {
  it("caps the result at 4 and preserves order", () => {
    const stops = buildStopStrings({
      charName: "Char",
      userName: "User",
      namesAsStopStrings: false, // isolate the custom list
      customStopStrings: ["one", "two", "three", "four", "five", "six"],
    });
    expect(stops).toEqual(["one", "two", "three", "four"]);
  });

  it("counts the auto name-stop strings against the same cap", () => {
    // namesAsStopStrings adds `\nUser:` and `User:` (2), leaving room for 2 customs.
    const stops = buildStopStrings({
      charName: "Char",
      userName: "User",
      customStopStrings: ["a", "b", "c", "d"],
    });
    expect(stops).toHaveLength(4);
    expect(stops.slice(0, 2)).toEqual(["\nUser:", "User:"]);
  });
});
