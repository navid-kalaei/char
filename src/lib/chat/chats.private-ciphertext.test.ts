// Slice 2 — the chat store's backstop: a PRIVATE chat stores `enc:v2:`
// envelopes only. Every text writer (appendMessage, editMessage, addSwipe,
// setSwipes, renameChat, setAuthorsNote) refuses plaintext for a private chat
// with PlaintextRefused BEFORE any write, so a future caller that skips the
// route check still cannot store prose. And the ciphertext append door
// (appendPrivateMessages) answers not_found / not_private / conflict without
// writing. The DB is stubbed: what is asserted is the gate, not the SQL — the
// queries were run once against Postgres and EXPLAINed at 200k rows.

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  results: [] as unknown[][],
  writes: vi.fn(),
  /** Every `.where(…)` condition, in call order. */
  wheres: [] as unknown[],
}));

/** A drizzle-ish builder: every method chains; awaiting it resolves to the next
 *  queued result. */
function chain(onWrite = false): unknown {
  const next = () => Promise.resolve(h.results.shift() ?? []);
  const p: unknown = new Proxy(
    {},
    {
      get(_t, key) {
        if (key === "then") {
          return (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => next().then(ok, ko);
        }
        if (key === "where") {
          return (cond: unknown) => {
            h.wheres.push(cond);
            return p;
          };
        }
        return () => p;
      },
    },
  );
  if (onWrite) h.writes();
  return p;
}
const tx = {
  select: () => chain(),
  insert: () => chain(true),
  update: () => chain(true),
  delete: () => chain(true),
};

vi.mock("@/lib/chat/chat-locks", async (orig) => ({
  ...(await orig<typeof import("@/lib/chat/chat-locks")>()),
  withChatTx: (_key: string, fn: (t: unknown) => Promise<unknown>) => fn(tx),
}));
vi.mock("@/lib/chat/chat-stats", () => ({ scheduleStatsRefresh: () => {} }));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  addSwipe,
  appendMessage,
  appendPrivateMessages,
  editMessage,
  MessageAddressError,
  renameChat,
  selectSwipe,
  setAuthorsNote,
  setMessageHidden,
  setSummary,
  setSwipes,
} from "@/lib/chat/chats";
import { MAX_TITLE_ENVELOPE_CHARS, PlaintextRefused } from "@/lib/chat/private-chat";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";

const ENV = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: ENVELOPE_MIN_BYTES - 1 }, (_, i) => i)));

function chatRow(isPrivate: boolean) {
  return {
    id: "c1",
    shortId: "ref1",
    userId: "u1",
    characterId: "card1",
    lineageId: "lin1",
    title: "",
    summary: "",
    summarisedThrough: 0,
    vectorIndexedThrough: 0,
    extractedThrough: 0,
    extractionFailures: 0,
    authorsNote: "",
    replyTokensOverride: null,
    createdAt: 1,
    updatedAt: 1,
    version: 3,
    sourceHash: null,
    forkedFromPublishedChatId: null,
    forkedFromSeq: null,
    private: isPrivate,
    wrappedDek: isPrivate ? ENV : null,
  };
}
const msgRow = { id: "m1", chatId: "c1", seq: 0, role: "character", content: ENV, at: 1, hidden: false, swipeId: null };
/** An envelope `bytes` long (header included) — shape only. */
const envOf = (bytes: number) => ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: bytes - 1 }, (_, i) => i % 256)));

/** Queue the reads readChatByIdWith makes: the row, its messages, its swipes. */
function loadChat(isPrivate: boolean): void {
  h.results = [[chatRow(isPrivate)], [msgRow], []];
}

const writers: Array<[string, (text: string) => Promise<unknown>]> = [
  ["appendMessage", (t) => appendMessage("u1", "c1", { role: "user", content: t })],
  ["editMessage", (t) => editMessage("u1", "c1", 0, t, "m1")],
  ["addSwipe", (t) => addSwipe("u1", "c1", 0, t, "m1")],
  ["setSwipes", (t) => setSwipes("u1", "c1", 0, [ENV, t], 0, "m1")],
  ["renameChat", (t) => renameChat("u1", "c1", t)],
  ["setAuthorsNote", (t) => setAuthorsNote("u1", "c1", t)],
];

describe("chat store — a private chat refuses plaintext before any write", () => {
  beforeEach(() => h.writes.mockReset());

  for (const [name, write] of writers) {
    it(`${name}: plaintext → PlaintextRefused, nothing written`, async () => {
      loadChat(true);
      const err = await write("the dragon was real").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlaintextRefused);
      expect(h.writes).not.toHaveBeenCalled();
    });

    it(`${name}: an envelope passes the gate (reaches a write)`, async () => {
      loadChat(true);
      await write(ENV).catch(() => {});
      expect(h.writes).toHaveBeenCalled();
    });

    it(`${name}: a NORMAL chat takes plaintext as before`, async () => {
      loadChat(false);
      await write("the dragon was real").catch(() => {});
      expect(h.writes).toHaveBeenCalled();
    });
  }

  it("a title / note may be cleared with \"\" (no text written)", async () => {
    loadChat(true);
    await renameChat("u1", "c1", "").catch(() => {});
    loadChat(true);
    await setAuthorsNote("u1", "c1", "").catch(() => {});
    expect(h.writes).toHaveBeenCalledTimes(2);
  });

  it("appendMessage: a plaintext SWIPE beside an envelope content is refused", async () => {
    loadChat(true);
    const err = await appendMessage("u1", "c1", { role: "character", content: ENV, swipes: [ENV, "prose"], swipe_id: 0 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PlaintextRefused);
  });
});

describe("a private title is bounded to a sealed CHAT_TITLE_MAX", () => {
  beforeEach(() => h.writes.mockReset());

  it("an envelope longer than a sealed title is refused; one within it passes", async () => {
    const tooLong = envOf(600); // a well-formed envelope, past a sealed 120-char title
    expect(tooLong.length).toBeGreaterThan(MAX_TITLE_ENVELOPE_CHARS);
    loadChat(true);
    expect(await renameChat("u1", "c1", tooLong).catch((e: unknown) => e)).toBeInstanceOf(PlaintextRefused);
    expect(h.writes).not.toHaveBeenCalled();
    const fits = envOf(Math.floor(((MAX_TITLE_ENVELOPE_CHARS - ENVELOPE_PREFIX.length) / 4) * 3) - 2);
    expect(fits.length).toBeLessThanOrEqual(MAX_TITLE_ENVELOPE_CHARS);
    loadChat(true);
    await renameChat("u1", "c1", fits).catch(() => {});
    expect(h.writes).toHaveBeenCalled();
  });
});

describe("index-addressed writes check the message id inside the lock", () => {
  beforeEach(() => h.writes.mockReset());
  const ops: Array<[string, (id?: string) => Promise<unknown>, boolean]> = [
    ["editMessage", (id) => editMessage("u1", "c1", 0, ENV, id), true],
    ["addSwipe", (id) => addSwipe("u1", "c1", 0, ENV, id), true],
    ["setSwipes", (id) => setSwipes("u1", "c1", 0, [ENV], 0, id), true],
    ["setMessageHidden", (id) => setMessageHidden("u1", "c1", 0, true, id), false],
  ];

  for (const [name, op, textWrite] of ops) {
    it(`${name}: a different id at that index → message_moved, nothing written`, async () => {
      loadChat(true);
      const err = await op("someone-else").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MessageAddressError);
      expect((err as MessageAddressError).reason).toBe("moved");
      expect(h.writes).not.toHaveBeenCalled();
    });

    it(`${name}: a normal chat without an id still works`, async () => {
      loadChat(false);
      await op(undefined).catch(() => {});
      expect(h.writes).toHaveBeenCalled();
    });

    if (textWrite) {
      it(`${name}: a PRIVATE chat's text write without an id → message_id_required`, async () => {
        loadChat(true);
        const err = await op(undefined).catch((e: unknown) => e);
        expect((err as MessageAddressError).reason).toBe("missing");
        expect(h.writes).not.toHaveBeenCalled();
      });
    }
  }

  it("selectSwipe: a mismatched id → moved (needs a swiped message)", async () => {
    h.results = [[chatRow(false)], [{ ...msgRow, swipeId: 0 }], [{ messageId: "m1", idx: 0, content: "a" }, { messageId: "m1", idx: 1, content: "b" }]];
    const err = await selectSwipe("u1", "c1", 0, 1, "other").catch((e: unknown) => e);
    expect((err as MessageAddressError).reason).toBe("moved");
    expect(h.writes).not.toHaveBeenCalled();
  });
});

describe("setSummary — never for a private chat", () => {
  beforeEach(() => h.writes.mockReset());

  it("refuses any summary write (even an envelope), nothing written", async () => {
    loadChat(true);
    expect(await setSummary("u1", "c1", ENV, 1).catch((e: unknown) => e)).toBeInstanceOf(PlaintextRefused);
    expect(h.writes).not.toHaveBeenCalled();
  });

  it("a normal chat's summary is written as before", async () => {
    loadChat(false);
    await setSummary("u1", "c1", "they met", 1).catch(() => {});
    expect(h.writes).toHaveBeenCalled();
  });
});

describe("appendPrivateMessages — the ciphertext append door", () => {
  beforeEach(() => {
    h.writes.mockReset();
    h.wheres = [];
  });

  it("the ownership read is scoped by the caller's userId (an IDOR without it)", async () => {
    h.results = [[]];
    await appendPrivateMessages("user-A", "c1", [msg]);
    const first = h.wheres[0];
    if (!first) throw new Error("no where clause");
    const q = new PgDialect().sqlToQuery(first as SQL);
    expect(q.sql).toContain('"user_id"');
    expect(q.params).toContain("user-A");
  });
  const msg = { id: "5b1c7a52-3f7c-4c55-9f0e-1d2b3c4d5e6f", role: "user" as const, content: ENV };

  it("unknown / not-yours chat → not_found, nothing written", async () => {
    h.results = [[]];
    expect(await appendPrivateMessages("u1", "c1", [msg])).toEqual({ kind: "not_found" });
    expect(h.writes).not.toHaveBeenCalled();
  });

  it("a normal chat → not_private, nothing written", async () => {
    h.results = [[{ id: "c1", private: false }]];
    expect(await appendPrivateMessages("u1", "c1", [msg])).toEqual({ kind: "not_private" });
    expect(h.writes).not.toHaveBeenCalled();
  });

  it("plaintext that slipped past the schema → PlaintextRefused before the insert", async () => {
    h.results = [[{ id: "c1", private: true }]];
    const err = await appendPrivateMessages("u1", "c1", [{ ...msg, content: "prose" }]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlaintextRefused);
    expect(h.writes).not.toHaveBeenCalled();
  });

  it("an id that already exists ANYWHERE (fewer rows inserted) → conflict", async () => {
    // chat row, MAX(seq), then the insert's RETURNING: zero rows came back.
    h.results = [[{ id: "c1", private: true }], [{ maxSeq: 4 }], []];
    expect(await appendPrivateMessages("u1", "c1", [msg])).toEqual({ kind: "conflict" });
  });

  it("all ids new → appended", async () => {
    h.results = [[{ id: "c1", private: true }], [{ maxSeq: null }], [{ id: msg.id }], []];
    expect(await appendPrivateMessages("u1", "c1", [msg])).toEqual({ kind: "appended", count: 1 });
  });
});
