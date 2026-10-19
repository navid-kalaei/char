// The stranded-turn predicate (audit ST-F2): what the thread resumes on mount.

import { describe, expect, it } from "vitest";
import { isStrandedTurn, STRANDED_AFTER_MS } from "./use-studio-thread";
import type { StudioTurnWire } from "@/lib/studio/studio-schema";

/** A studio wire image with its three tiers (`imageTierUrls` shape). */
const wireImage = (id: string, url: string) => ({ id, url, tileUrl: `${url}?tile=1`, viewUrl: `${url}?view=1` });

const NOW = 10_000_000;
function turn(over: Partial<StudioTurnWire> = {}): StudioTurnWire {
  return {
    id: "t1",
    seq: 1,
    userText: "make one",
    status: "ready",
    assistant: null,
    imagesRequested: 2,
    images: [],
    failures: [],
    reference: null,
    filling: false,
    createdAt: NOW - STRANDED_AFTER_MS - 1,
    ...over,
  };
}

describe("isStrandedTurn", () => {
  it("a ready, short, failure-free, unfilled turn older than the window is stranded", () => {
    expect(isStrandedTurn(turn(), NOW)).toBe(true);
  });
  it("too young: another tab's request loop may still own it", () => {
    expect(isStrandedTurn(turn({ createdAt: NOW - 1000 }), NOW)).toBe(false);
  });
  it("the server is filling it", () => {
    expect(isStrandedTurn(turn({ filling: true }), NOW)).toBe(false);
  });
  it("a recorded failure means the loop DID run — the chip, not a silent re-spend", () => {
    expect(isStrandedTurn(turn({ failures: [{ code: "insufficient_balance", at: 1 }] }), NOW)).toBe(false);
  });
  it("complete / not ready", () => {
    expect(isStrandedTurn(turn({ images: [wireImage("a", "/a"), wireImage("b", "/b")] }), NOW)).toBe(false);
    expect(isStrandedTurn(turn({ status: "queued" }), NOW)).toBe(false);
  });
});
