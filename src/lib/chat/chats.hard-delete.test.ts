// Slice 4 — `hardDeleteChat`, the per-chat HARD delete "Make private" needs.
// Asserted: the legal hold is checked before ANY statement (L1); every delete
// is scoped by user_id; the tables the `chat` cascade can't reach
// (vector_memory, chat_archive, chat_deleted) are deleted too; images go
// through the image door, and only when asked. The DB is stubbed — the SQL is
// rendered with PgDialect, and the statements were run once against Postgres.
// Row-level "zero rows left in every table" is the booted suite's job.

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const st = {
    /** Queued results for awaited selects / returning deletes, in call order. */
    results: [] as unknown[][],
    /** Every statement, in order: kind + table + its WHERE. */
    stmts: [] as Array<{ kind: string; table: unknown; where?: unknown }>,
    held: false,
    /** Hold checks that pass before `held` takes effect (the in-tx re-check). */
    heldAfter: 0,
    tombstone: vi.fn(),
    deleteUserImage: vi.fn(),
    exec: {} as Record<string, (t?: unknown) => unknown>,
  };
  const chain = (kind: string, table?: unknown): unknown => {
    const stmt: { kind: string; table: unknown; where?: unknown } = { kind, table };
    st.stmts.push(stmt);
    const next = () => Promise.resolve(st.results.shift() ?? []);
    const p: unknown = new Proxy(
      {},
      {
        get(_t, key) {
          if (key === "then") return (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => next().then(ok, ko);
          if (key === "from") return (t: unknown) => ((stmt.table = t), p);
          if (key === "where") return (cond: unknown) => ((stmt.where = cond), p);
          return () => p;
        },
      },
    );
    return p;
  };
  st.exec = {
    select: () => chain("select"),
    delete: (t) => chain("delete", t),
    insert: (t) => chain("insert", t),
    update: (t) => chain("update", t),
  };
  return st;
});

vi.mock("@/db/index", async (orig) => ({ ...(await orig<typeof import("@/db/index")>()), db: h.exec }));
vi.mock("@/lib/chat/chat-locks", async (orig) => ({
  ...(await orig<typeof import("@/lib/chat/chat-locks")>()),
  withChatTx: (_key: string, fn: (t: unknown) => Promise<unknown>) => fn(h.exec),
}));
vi.mock("@/lib/chat/chat-stats", () => ({ scheduleStatsRefresh: () => {} }));
vi.mock("@/lib/community/published-chats", () => ({ tombstonePublishedChatBySource: h.tombstone }));
vi.mock("@/lib/images/library", () => ({ deleteUserImage: h.deleteUserImage }));
vi.mock("@/lib/prompts/platform", () => ({ getPromptPlatform: () => ({}) }));
vi.mock("@/lib/community/legal-hold", async (orig) => {
  const real = await orig<typeof import("@/lib/community/legal-hold")>();
  return {
    ...real,
    assertNotHeld: (_u: string, door: string) => {
      if (h.held && h.heldAfter-- <= 0) throw new real.LegalHoldError(door);
      return Promise.resolve();
    },
  };
});
vi.mock("@/lib/report-error", () => ({ reportError: () => {} }));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { chat, chatArchive, chatDeleted, imageRenderTask, vectorMemory } from "@/db/index";
import { ChatChangedError, deleteChatsForCharacter, hardDeleteChat } from "@/lib/chat/chats";
import { LegalHoldError } from "@/lib/community/legal-hold";

const render = (w: unknown) => new PgDialect().sqlToQuery(w as SQL);
const deletes = () => h.stmts.filter((s) => s.kind === "delete");

beforeEach(() => {
  h.results = [];
  h.stmts = [];
  h.held = false;
  h.heldAfter = 0;
  h.tombstone.mockReset();
  h.deleteUserImage.mockReset();
});

describe("hardDeleteChat", () => {
  it("a held account → LegalHoldError before ANY statement (no unpublish, no read, no delete)", async () => {
    h.held = true;
    const err = await hardDeleteChat("u1", "c1", { deleteImages: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LegalHoldError);
    expect(h.stmts).toEqual([]);
    expect(h.tombstone).not.toHaveBeenCalled();
    expect(h.deleteUserImage).not.toHaveBeenCalled();
  });

  it("deletes the chat, its vectors and both registry rows — each scoped by user_id", async () => {
    h.results = [[{ ref: "img1" }, { ref: "img2" }], [{ id: "c1" }]];
    const out = await hardDeleteChat("u1", "c1");
    expect(out).toEqual({ deleted: true, images: { detached: 2, deleted: 0 } });
    // The unpublish runs in the delete's transaction (h.exec stands in for tx).
    expect(h.tombstone).toHaveBeenCalledWith("u1", "c1", h.exec);
    expect(h.deleteUserImage).not.toHaveBeenCalled();
    // No deleteImages → the render tasks' prompts are not touched.
    expect(h.stmts.some((s) => s.table === imageRenderTask)).toBe(false);
    const tables = deletes().map((s) => s.table);
    expect(tables).toEqual([chat, vectorMemory, chatArchive, chatDeleted]);
    for (const s of deletes()) {
      const q = render(s.where);
      expect(q.sql).toMatch(/"user_id" = \$\d/);
      expect(q.params).toContain("u1");
      expect(q.params).toContain("c1");
    }
    // The image lookup is user-scoped too.
    const imageRead = h.stmts.find((s) => s.kind === "select");
    expect(render(imageRead?.where).params).toContain("u1");
  });

  it("deleteImages → finished tasks' prompts blanked in the tx; images deleted AFTER the chat, counted", async () => {
    // refs · render-task update · chat delete
    h.results = [[{ ref: "img1" }, { ref: "img2" }, { ref: "img3" }], [], [{ id: "c1" }]];
    const atCall: number[] = [];
    h.deleteUserImage
      .mockImplementationOnce(() => (atCall.push(h.stmts.length), Promise.resolve(true)))
      .mockRejectedValueOnce(new LegalHoldError("deleteUserImage"))
      .mockRejectedValueOnce(new Error("R2 down")); // reported, never rolls back
    const out = await hardDeleteChat("u1", "c1", { deleteImages: true });
    expect(h.deleteUserImage.mock.calls).toEqual([["u1", "img1"], ["u1", "img2"], ["u1", "img3"]]);
    expect(out).toEqual({ deleted: true, images: { detached: 2, deleted: 1 } });
    // Every statement (the chat delete included) ran before the first image delete.
    expect(atCall[0]).toBe(h.stmts.length);
    const upd = h.stmts.find((s) => s.kind === "update" && s.table === imageRenderTask);
    const q = render(upd?.where);
    expect(q.sql).toMatch(/"user_id" = \$\d.*"chat_id" = \$\d.*"status" in/);
    expect(q.params).toEqual(["u1", "c1", "delivered", "failed", "expired"]);
    // Before the chat delete (its FK would NULL chat_id first).
    expect(h.stmts.findIndex((s) => s === upd)).toBeLessThan(h.stmts.findIndex((s) => s.kind === "delete" && s.table === chat));
  });

  it("a hold placed after the first check → refused inside the tx: no unpublish, no delete, no image", async () => {
    h.held = true;
    h.heldAfter = 1;
    h.results = [[{ ref: "img1" }]];
    const err = await hardDeleteChat("u1", "c1", { deleteImages: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LegalHoldError);
    expect(h.tombstone).not.toHaveBeenCalled();
    expect(deletes()).toEqual([]);
    expect(h.deleteUserImage).not.toHaveBeenCalled();
  });

  it("expectVersion: the delete is guarded by it; a changed chat → ChatChangedError, nothing else", async () => {
    // refs · render-task update · chat delete (0 rows) · still-there read
    h.results = [[{ ref: "img1" }], [], [], [{ id: "c1" }]];
    const err = await hardDeleteChat("u1", "c1", { deleteImages: true, expectVersion: 7 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatChangedError);
    const chatDelete = deletes().find((s) => s.table === chat);
    expect(render(chatDelete?.where).sql).toMatch(/"version" = \$\d/);
    expect(render(chatDelete?.where).params).toContain(7);
    expect(deletes().map((s) => s.table)).toEqual([chat]); // no vectors, no registries
    expect(h.deleteUserImage).not.toHaveBeenCalled();
  });

  it("expectVersion on a chat already gone → deleted:false (not a change)", async () => {
    h.results = [[], [], []];
    expect(await hardDeleteChat("u1", "c1", { expectVersion: 7 })).toEqual({ deleted: false, images: { detached: 0, deleted: 0 } });
  });

  it("is idempotent: a second call finds nothing and reports deleted:false", async () => {
    h.results = [[], []];
    expect(await hardDeleteChat("u1", "c1")).toEqual({ deleted: false, images: { detached: 0, deleted: 0 } });
  });
});

describe("deleteChatsForCharacter — the per-chat teardown, vectors included", () => {
  it("tears each chat down with its vector_memory and registries", async () => {
    h.results = [[{ id: "c1" }, { id: "c2" }], [], [{ id: "c1" }], [], [{ id: "c2" }]];
    await deleteChatsForCharacter("u1", "lin1");
    const vec = deletes().filter((s) => s.table === vectorMemory).map((s) => render(s.where).params);
    expect(vec).toEqual([
      ["u1", "c1"],
      ["u1", "c2"],
    ]);
  });
});
