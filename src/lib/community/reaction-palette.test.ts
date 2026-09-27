import { describe, expect, it } from "vitest";
import {
  GENERAL_REACTIONS,
  NEGATIVE_REACTIONS,
  NEGATIVE_REACTION_TARGET,
  REACTION_EMOJI,
  REACTION_TARGET_KINDS,
  isNegativeReaction,
  lovedTotal,
  reactionsFor,
} from "@/lib/community/types";
import { ReactionTargetSchema, ReactionToggleSchema } from "@/lib/community/validators";

// Drift guard for the reaction palette's two rules. "Most loved" (Discover,
// gallery), the profile/OG/library totals and the gallery Trending sort run a
// plain COUNT(*) over `reaction` WITHOUT an emoji filter — they are only right
// because the negatives can never land on their target kinds. If someone widens
// `reactionsFor`, this fails and points at those queries instead of silently
// letting 😡 push a character up "Most loved".

describe("reaction palette", () => {
  it("general and negative groups are disjoint and make up the whole set", () => {
    const general = new Set<string>(GENERAL_REACTIONS);
    for (const e of NEGATIVE_REACTIONS) expect(general.has(e), e).toBe(false);
    expect(REACTION_EMOJI).toEqual([...GENERAL_REACTIONS, ...NEGATIVE_REACTIONS]);
  });

  it("the heart is stored WITH its variation selector", () => {
    expect([...GENERAL_REACTIONS[0]].map((c) => c.codePointAt(0))).toEqual([0x2764, 0xfe0f]);
  });

  it("only story messages offer the negatives", () => {
    expect(NEGATIVE_REACTION_TARGET).toBe("chat_message");
    for (const kind of REACTION_TARGET_KINDS) {
      const expected = kind === "chat_message" ? REACTION_EMOJI : GENERAL_REACTIONS;
      expect(reactionsFor(kind), kind).toEqual(expected);
    }
  });

  it("lovedTotal ignores the negatives", () => {
    expect(lovedTotal({})).toBe(0);
    expect(lovedTotal({ "❤️": 3, "😂": 2, "😡": 5, "🤬": 1 })).toBe(5);
  });

  it("isNegativeReaction matches exactly the negative group", () => {
    for (const e of REACTION_EMOJI) {
      expect(isNegativeReaction(e), e).toBe((NEGATIVE_REACTIONS as readonly string[]).includes(e));
    }
  });
});

describe("ReactionToggleSchema", () => {
  it("accepts a general reaction on every target kind", () => {
    for (const targetKind of REACTION_TARGET_KINDS) {
      expect(
        ReactionToggleSchema.safeParse({ targetKind, targetId: "x", emoji: "😂" }).success,
        targetKind,
      ).toBe(true);
    }
  });

  it("accepts a negative on a story message", () => {
    for (const emoji of NEGATIVE_REACTIONS) {
      expect(
        ReactionToggleSchema.safeParse({ targetKind: "chat_message", targetId: "s1:2", emoji }).success,
      ).toBe(true);
    }
  });

  it("refuses a negative anywhere else, on the emoji field", () => {
    for (const targetKind of REACTION_TARGET_KINDS.filter((k) => k !== "chat_message")) {
      const r = ReactionToggleSchema.safeParse({ targetKind, targetId: "x", emoji: "😡" });
      expect(r.success, targetKind).toBe(false);
      expect(r.error?.issues[0]?.path).toEqual(["emoji"]);
    }
  });

  it("refuses the retired glyphs and a heart without its variation selector", () => {
    for (const emoji of ["♥", "✦", "❤"]) {
      expect(
        ReactionToggleSchema.safeParse({ targetKind: "character", targetId: "x", emoji }).success,
        emoji,
      ).toBe(false);
    }
  });

  it("the target schema alone validates the GET re-read path", () => {
    expect(ReactionTargetSchema.safeParse({ targetKind: "image", targetId: "x" }).success).toBe(true);
    expect(ReactionTargetSchema.safeParse({ targetKind: "chat", targetId: "x" }).success).toBe(false);
  });
});
