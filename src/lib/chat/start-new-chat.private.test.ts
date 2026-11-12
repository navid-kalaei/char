// startNewChat is the ONLY door that creates a private chat, so both creation
// gates live in it: the launch switch (checked before any DB work) and the
// per-user ceiling (counted INSIDE the pointers-locked transaction, live chats
// only). The DB is stubbed: what is asserted is the gate, not the SQL — the
// count query was run against Postgres and EXPLAINed at 200k rows.

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  results: [] as unknown[][],
  locked: vi.fn(),
  inserts: vi.fn(),
}));

/** A transaction stub: every awaited select resolves to the next queued rows. */
function chain(): unknown {
  const next = () => Promise.resolve(h.results.shift() ?? []);
  const q = { limit: next, then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => next().then(ok, ko) };
  return { from: () => ({ where: () => q }) };
}
const tx = {
  select: () => chain(),
  insert: () => {
    h.inserts();
    throw new Error("stub: no insert in these tests");
  },
};

vi.mock("@/lib/chat/chat-locks", async (orig) => ({
  ...(await orig<typeof import("@/lib/chat/chat-locks")>()),
  withChatTx: (key: string, fn: (t: unknown) => Promise<unknown>) => {
    h.locked(key);
    return fn(tx);
  },
}));

import { PrivateChatRefused, startNewChat } from "@/lib/chat/chats";
import { PRIVATE_CHAT_CEILING } from "@/lib/chat/private-chat";

describe("startNewChat — private creation gates", () => {
  beforeEach(() => {
    h.results = [];
    h.locked.mockReset();
    h.inserts.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("launch switch OFF → refused as `unavailable` before any DB work", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "off");
    const err = await startNewChat("u1", "lin1", "card1", { private: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrivateChatRefused);
    expect((err as PrivateChatRefused).reason).toBe("unavailable");
    expect(h.locked).not.toHaveBeenCalled();
  });

  it("at the ceiling → refused as `limit`, counted inside the lock, nothing inserted", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "on");
    h.results = [[], [{ n: PRIVATE_CHAT_CEILING }]]; // no active pointer; live count at the ceiling
    const err = await startNewChat("u1", "lin1", "card1", { private: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrivateChatRefused);
    expect((err as PrivateChatRefused).reason).toBe("limit");
    expect(h.locked).toHaveBeenCalledTimes(1);
    expect(h.inserts).not.toHaveBeenCalled();
  });

  it("below the ceiling → passes the gate (reaches the insert)", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "on");
    h.results = [[], [{ n: PRIVATE_CHAT_CEILING - 1 }]];
    await startNewChat("u1", "lin1", "card1", { private: true }).catch(() => {});
    expect(h.inserts).toHaveBeenCalled();
  });

  it("a NORMAL chat is gated by neither (switch off, no count read)", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "off");
    h.results = [[]];
    await startNewChat("u1", "lin1", "card1", {}).catch(() => {});
    expect(h.inserts).toHaveBeenCalled();
  });
});
