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
  entitled: true,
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

vi.mock("@/lib/privacy/entitlement", () => ({ privateChatsEntitled: () => Promise.resolve(h.entitled) }));

import { openerSeed, PrivateChatRefused, startNewChat } from "@/lib/chat/chats";
import { PRIVATE_CHAT_CEILING } from "@/lib/chat/private-chat";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";

/** A well-formed `enc:v2:` wrapped key (shape only — nothing opens it). */
const wrappedDek = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: ENVELOPE_MIN_BYTES - 1 }, (_, i) => i)));
const priv = { private: true, wrappedDek };

describe("startNewChat — private creation gates", () => {
  beforeEach(() => {
    h.results = [];
    h.locked.mockReset();
    h.inserts.mockReset();
    h.entitled = true;
  });

  // Slice 4 (§11.2): a lapsed pass refuses CREATING a private chat.
  it("pass lapsed → refused as `lapsed`, before the lock", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "on");
    h.entitled = false;
    const err = await startNewChat("u1", "lin1", "card1", priv).catch((e: unknown) => e);
    expect((err as PrivateChatRefused).reason).toBe("lapsed");
    expect(h.locked).not.toHaveBeenCalled();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("launch switch OFF → refused as `unavailable` before any DB work", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "off");
    const err = await startNewChat("u1", "lin1", "card1", priv).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrivateChatRefused);
    expect((err as PrivateChatRefused).reason).toBe("unavailable");
    expect(h.locked).not.toHaveBeenCalled();
  });

  it("at the ceiling → refused as `limit`, counted inside the lock, nothing inserted", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "on");
    h.results = [[], [{ n: PRIVATE_CHAT_CEILING }]]; // no active pointer; live count at the ceiling
    const err = await startNewChat("u1", "lin1", "card1", priv).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrivateChatRefused);
    expect((err as PrivateChatRefused).reason).toBe("limit");
    expect(h.locked).toHaveBeenCalledTimes(1);
    expect(h.inserts).not.toHaveBeenCalled();
  });

  it("below the ceiling → passes the gate (reaches the insert)", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "on");
    h.results = [[], [{ n: PRIVATE_CHAT_CEILING - 1 }]];
    await startNewChat("u1", "lin1", "card1", priv).catch(() => {});
    expect(h.inserts).toHaveBeenCalled();
  });

  // Slice 2: a private chat is born with its wrapped key (guard: the
  // `isEnvelope(opts.wrappedDek)` line in startNewChat).
  it("private without a wrapped key (or with plaintext) → `key_required`, before any DB work", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "on");
    for (const opts of [{ private: true }, { private: true, wrappedDek: "not-a-key" }]) {
      const err = await startNewChat("u1", "lin1", "card1", opts).catch((e: unknown) => e);
      expect((err as PrivateChatRefused).reason).toBe("key_required");
    }
    expect(h.locked).not.toHaveBeenCalled();
  });

  it("a NORMAL chat is gated by neither (switch off, no count read)", async () => {
    vi.stubEnv("CHAR_PRIVATE_CHATS", "off");
    h.results = [[]];
    await startNewChat("u1", "lin1", "card1", {}).catch(() => {});
    expect(h.inserts).toHaveBeenCalled();
  });
});

describe("openerSeed — the one opener rule (server seed + private create response)", () => {
  it("trims, drops blank greetings, and carries greetings only beside a first message", () => {
    expect(openerSeed({ seedFirstMessage: "  Hi.  ", seedGreetings: [" Yo ", " ", "Hey"] })).toEqual({
      firstMessage: "Hi.",
      alternateGreetings: ["Yo", "Hey"],
    });
    expect(openerSeed({ seedFirstMessage: "  ", seedGreetings: ["Yo"] })).toEqual({
      firstMessage: null,
      alternateGreetings: [],
    });
  });
});
