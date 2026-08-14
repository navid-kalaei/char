import { afterEach, describe, expect, it } from "vitest";
import { makeSlotPool } from "@/lib/slot-pool";
import { acquireChatSlot, chatSlotsInFlight } from "@/lib/inference/chat-concurrency";

// The pool is what turns a saturated box into a clean 503 instead of an OOM, so
// the semantics BOTH pipelines depend on (idempotent release, `<=0` disables,
// cap re-read per acquire) are asserted here once rather than in each of them.

describe("slot pool", () => {
  it("seats up to the cap and refuses the next", () => {
    const pool = makeSlotPool(() => 2);
    const a = pool.acquire();
    const b = pool.acquire();
    const c = pool.acquire();
    expect([a, b].every((r) => r !== null)).toBe(true);
    expect(c).toBeNull();
    expect(pool.inFlight()).toBe(2);
  });

  it("double release frees exactly ONE slot", () => {
    // The bug this guards: a release called twice (route finally + pump end)
    // silently raises the cap for everyone else.
    const pool = makeSlotPool(() => 2);
    const a = pool.acquire();
    pool.acquire();
    a?.();
    a?.();
    expect(pool.inFlight()).toBe(1);
    expect(pool.acquire()).not.toBeNull();
    expect(pool.acquire()).toBeNull();
  });

  it("a freed slot is re-usable", () => {
    const pool = makeSlotPool(() => 1);
    const a = pool.acquire();
    expect(pool.acquire()).toBeNull();
    a?.();
    expect(pool.inFlight()).toBe(0);
    expect(pool.acquire()).not.toBeNull();
  });

  it("cap <= 0 disables the guard entirely (the escape hatch)", () => {
    const pool = makeSlotPool(() => 0);
    const releases = [pool.acquire(), pool.acquire(), pool.acquire()];
    expect(releases.every((r) => r !== null)).toBe(true);
    expect(pool.inFlight()).toBe(0);
  });

  it("re-reads the cap on every acquire, so a knob change needs no restart", () => {
    let cap = 1;
    const pool = makeSlotPool(() => cap);
    const a = pool.acquire();
    expect(pool.acquire()).toBeNull();
    cap = 3;
    expect(pool.acquire()).not.toBeNull();
    a?.();
  });
});

describe("chat concurrency cap", () => {
  afterEach(() => {
    delete process.env.CHAR_CHAT_MAX_CONCURRENT;
  });

  it("is driven by CHAR_CHAT_MAX_CONCURRENT (numEnv, not Number())", () => {
    process.env.CHAR_CHAT_MAX_CONCURRENT = "1";
    const a = acquireChatSlot();
    expect(a).not.toBeNull();
    expect(acquireChatSlot()).toBeNull();
    expect(chatSlotsInFlight()).toBe(1);
    a?.();
    expect(chatSlotsInFlight()).toBe(0);
  });

  it("falls back to the default cap when the knob is garbage, never to 0", () => {
    // numEnv's whole point: `=on` would be NaN through Number(), and a NaN cap
    // compares false against everything — the guard would seat unlimited turns
    // (or none) depending on which way the comparison fell.
    process.env.CHAR_CHAT_MAX_CONCURRENT = "sixty-four";
    const a = acquireChatSlot();
    expect(a).not.toBeNull();
    expect(chatSlotsInFlight()).toBe(1);
    a?.();
  });
});
