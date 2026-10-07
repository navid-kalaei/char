import { describe, expect, it } from "vitest";
import { blurOnEnter, sweepMap } from "@/lib/utils";

describe("sweepMap", () => {
  it("no-ops while the map is at or under maxSize", () => {
    const map = new Map([
      ["a", 1],
      ["b", 2],
    ]);
    sweepMap(map, 2, () => true);
    expect(map.size).toBe(2);
  });

  it("evicts only stale entries once over maxSize", () => {
    const map = new Map([
      ["stale", 1],
      ["fresh", 100],
      ["stale2", 2],
    ]);
    sweepMap(map, 2, (v) => v < 50);
    expect([...map.keys()]).toEqual(["fresh"]);
  });

  it("keeps everything when nothing is stale, even over maxSize", () => {
    const map = new Map([
      ["a", 1],
      ["b", 2],
    ]);
    sweepMap(map, 1, () => false);
    expect(map.size).toBe(2);
  });

  it("keeps entries holding a pending timer (chat-stats predicate shape)", () => {
    const now = 10_000;
    const windowMs = 4000;
    const map = new Map<string, { last: number; timer: object | null }>([
      ["expired-no-timer", { last: 0, timer: null }],
      ["expired-with-timer", { last: 0, timer: {} }],
      ["recent", { last: now - 1, timer: null }],
    ]);
    sweepMap(map, 1, (s) => !s.timer && now - s.last > windowMs);
    expect([...map.keys()]).toEqual(["expired-with-timer", "recent"]);
  });
});

describe("blurOnEnter", () => {
  it("blurs the field on Enter only", () => {
    const calls: string[] = [];
    const ev = (key: string) =>
      ({ key, currentTarget: { blur: () => calls.push(key) } }) as unknown as Parameters<typeof blurOnEnter>[0];
    blurOnEnter(ev("a"));
    blurOnEnter(ev("Enter"));
    expect(calls).toEqual(["Enter"]);
  });
});
