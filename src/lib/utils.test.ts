import { describe, expect, it, vi } from "vitest";
import { blurOnEnter, copyText, sweepMap, uuid } from "@/lib/utils";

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

describe("uuid", () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  it("is a v4 UUID when randomUUID exists", () => {
    expect(uuid()).toMatch(V4);
  });
  it("still is one on an insecure origin, where crypto.randomUUID is undefined", () => {
    // eslint-disable-next-line no-restricted-properties -- saving the real one to restore
    const orig = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      expect(uuid()).toMatch(V4);
      expect(uuid()).not.toBe(uuid());
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: orig, configurable: true });
    }
  });
});

describe("copyText", () => {
  it("uses the async clipboard when it exists", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      expect(await copyText("abc")).toBe(true);
      expect(writeText).toHaveBeenCalledWith("abc");
    } finally {
      Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    }
  });
  it("falls back to execCommand on an insecure origin, and reports false when that fails too", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    expect(await copyText("abc")).toBe(true);
    expect(exec).toHaveBeenCalledWith("copy");
    document.execCommand = () => false;
    expect(await copyText("abc")).toBe(false);
  });
});
