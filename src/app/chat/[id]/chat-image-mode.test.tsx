// What the scene-derived prompt is actually built FROM (entry points 2a).
//
// This is the only non-trivial pure logic in image mode, and it decides what a
// metered task gets spent on: too little and the prompt is generic, the wrong
// turns and it visualises a moment the user has already left behind. Both
// failure modes are silent in the UI, so they're pinned here.

import { describe, expect, it } from "vitest";
import { isSceneSetting, sceneFrom } from "./chat-image-mode";
import type { Message } from "@/lib/chat/chat-message";

const turn = (role: Message["role"], content: string): Message => ({ role, content });

describe("sceneFrom", () => {
  it("labels speakers and keeps the excerpt in chat order", () => {
    const scene = sceneFrom(
      [turn("character", "She looks up."), turn("user", "I sit down.")],
      "Mrs Graves",
      "Alex",
    );
    expect(scene).toBe("Mrs Graves: She looks up.\n\nAlex: I sit down.");
  });

  it("keeps the NEWEST turns, not the oldest — the moment is the tail", () => {
    const many = Array.from({ length: 20 }, (_, i) => turn("character", `line ${i}`));
    const scene = sceneFrom(many, "C", "U");
    expect(scene).toContain("line 19");
    expect(scene).not.toContain("line 0\n");
  });

  it("skips hidden and empty turns (hidden is invisible to the model too)", () => {
    const scene = sceneFrom(
      [{ ...turn("character", "secret"), hidden: true }, turn("user", "  "), turn("character", "shown")],
      "C",
      "U",
    );
    expect(scene).toBe("C: shown");
  });

  it("is empty when there is nothing to visualise (the wand stays disabled)", () => {
    expect(sceneFrom([], "C", "U")).toBe("");
  });
});

// ── the moment nudge's trigger (2b) ─────────────────────────────────────────
// The throttle and the snooze are visible to the user the moment they misfire;
// the CUE test is the silent one — too loose and the pill nags every turn, too
// tight and the feature never appears at all.

describe("isSceneSetting", () => {
  it("fires on a turn that sets place, light and action together", () => {
    expect(
      isSceneSetting(
        "She shrugs off the grey cardigan and pins her hair up, the evening rain streaking the tall windows behind her desk.",
      ),
    ).toBe(true);
  });

  it("does not fire on dialogue", () => {
    expect(isSceneSetting('"Eyes on your work," she says, not looking up at you.')).toBe(false);
  });

  it("does not fire on a single cue family, however long", () => {
    expect(
      isSceneSetting(
        "The kitchen, the hallway, the bedroom, the balcony and the garden were all part of the house she had grown up in and never once thought about leaving.",
      ),
    ).toBe(false);
  });

  it("does not fire on a short line even with cues", () => {
    expect(isSceneSetting("She leans on the window.")).toBe(false);
  });
});
