// Slice 4 — the crossing routes refuse BEFORE anything is deleted or written.
// "Make private" preflight: every refusal reason, including `too_long`.
// Finalize: the launch switch, every mismatch (target not private / trashed /
// other lineage / different count, source already private), a trashed source (still deleted),
// a stale `originalVersion`, too long and a lapsed pass delete nothing; a
// legal hold maps to the ONE generic 409. Copy-to-normal: a normal source and
// an envelope in the body are refused; the note rides along; rate-limited.
// Stores are stubbed; the booted suite proves rows.

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  chats: new Map<string, { id: string; shortId: string; lineageId: string; private: boolean }>(),
  counts: new Map<string, number>(),
  chars: 100,
  trashed: new Set<string>(),
  entitled: true,
  rateOk: true,
  hardDelete: vi.fn(),
  createCopy: vi.fn(),
  setNote: vi.fn(),
}));

vi.mock("@/lib/auth/current-user", () => ({
  withUser:
    (fn: (req: Request, ctx: unknown, userId: string) => Promise<Response>) =>
    (req: Request, ctx: unknown) =>
      fn(req, ctx, "u1"),
}));
vi.mock("@/lib/chat/chats", () => {
  class ChatChangedError extends Error {}
  return {
    ChatChangedError,
    resolveChatRef: (_u: string, ref: string) => Promise.resolve(h.chats.get(ref) ?? null),
    countChatMessages: (_u: string, id: string) => Promise.resolve(h.counts.get(id) ?? 0),
    chatCrossingCounts: (_u: string, id: string) =>
      Promise.resolve({ messageCount: h.counts.get(id) ?? 0, imageCount: 2, blockedImageCount: 1, transcriptChars: h.chars }),
    hardDeleteChat: h.hardDelete,
    readChatMetaById: () => Promise.resolve({ lineageId: "lin1", characterId: "card1" }),
    createNormalCopyOfChat: h.createCopy,
    setAuthorsNote: h.setNote,
    chatToWire: (c: unknown) => c,
  };
});
vi.mock("@/lib/chat/chat-trash", () => ({ isChatDeleted: (_u: string, id: string) => Promise.resolve(h.trashed.has(id)) }));
vi.mock("@/lib/privacy/entitlement", async () => {
  const { NextResponse } = await import("next/server");
  return {
    privateChatsEntitled: () => Promise.resolve(h.entitled),
    privatePassLapsedResponse: () => NextResponse.json({ code: "private_pass_lapsed" }, { status: 403 }),
  };
});
vi.mock("@/lib/community/published-chats", () => ({ publishedStateForChat: () => Promise.resolve(null) }));
vi.mock("@/lib/report-error", () => ({ reportError: () => {} }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => Promise.resolve(h.rateOk ? { ok: true } : { ok: false, scope: "minute", limit: 5, retryAfterSec: 30 }),
}));

import { GET as preflight, POST as makePrivate } from "./route";
import { POST as copyToNormal } from "../copy-to-normal/route";
import { ChatChangedError } from "@/lib/chat/chats";
import { LegalHoldError } from "@/lib/community/legal-hold";
import { MAX_PRIVATE_TRANSCRIPT_CHARS, MAX_PRIVATE_TRANSCRIPT_MESSAGES } from "@/lib/chat/private-chat";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";

const ENV = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: ENVELOPE_MIN_BYTES - 1 }, (_, i) => i)));
const post = (body: unknown) =>
  new Request("http://x/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function seed(): void {
  h.chats.clear();
  h.counts.clear();
  h.trashed.clear();
  h.chats.set("src", { id: "s", shortId: "src", lineageId: "lin1", private: false });
  h.chats.set("dst", { id: "d", shortId: "dst", lineageId: "lin1", private: true });
  h.counts.set("s", 5);
  h.counts.set("d", 5);
}

beforeEach(() => {
  seed();
  vi.stubEnv("CHAR_PRIVATE_CHATS", "1");
  h.entitled = true;
  h.rateOk = true;
  h.chars = 100;
  h.hardDelete.mockReset();
  h.createCopy.mockReset();
  h.setNote.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("GET make-private — the preflight", () => {
  const read = async (ref = "src") => (await (await preflight(new Request("http://x/api"), ctx(ref))).json()) as Record<string, unknown>;

  it("eligible: counts, blocked images, not published", async () => {
    expect(await read()).toEqual({ eligible: true, messageCount: 5, imageCount: 2, blockedImageCount: 1, published: false });
  });

  const reasons: Array<[string, () => void, string]> = [
    ["switch off", () => vi.stubEnv("CHAR_PRIVATE_CHATS", "0"), "unavailable"],
    ["already private", () => h.chats.set("src", { id: "s", shortId: "src", lineageId: "lin1", private: true }), "already_private"],
    ["trashed", () => h.trashed.add("s"), "not_available"],
    ["pass lapsed", () => (h.entitled = false), "private_pass_lapsed"],
    ["too many messages", () => h.counts.set("s", MAX_PRIVATE_TRANSCRIPT_MESSAGES + 1), "too_long"],
    ["too many characters", () => (h.chars = MAX_PRIVATE_TRANSCRIPT_CHARS + 1), "too_long"],
  ];
  for (const [name, arrange, reason] of reasons) {
    it(`${name} → not eligible, reason ${reason}`, async () => {
      arrange();
      expect(await read()).toMatchObject({ eligible: false, reason });
    });
  }
});

describe("POST make-private — verifies before deleting", () => {
  const body = { privateChatRef: "dst", deleteImages: false, originalVersion: 7 };
  const go = (b: unknown = body) => makePrivate(post(b), ctx("src"));

  it("a matching copy → hardDeleteChat on the SOURCE, guarded by the version read", async () => {
    h.hardDelete.mockResolvedValue({ deleted: true, images: { detached: 2, deleted: 0 } });
    const res = await go();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, images: { detached: 2, deleted: 0 } });
    expect(h.hardDelete).toHaveBeenCalledWith("u1", "s", { deleteImages: false, expectVersion: 7 });
  });

  it("a TRASHED original is still hard-deleted (a soft delete keeps its plaintext rows)", async () => {
    h.trashed.add("s");
    h.hardDelete.mockResolvedValue({ deleted: true, images: { detached: 0, deleted: 0 } });
    const res = await go();
    expect(res.status).toBe(200);
    expect(h.hardDelete).toHaveBeenCalledWith("u1", "s", { deleteImages: false, expectVersion: 7 });
  });

  const refusals: Array<[string, () => void, number, string | undefined]> = [
    ["switch off", () => vi.stubEnv("CHAR_PRIVATE_CHATS", "0"), 403, "private_unavailable"],
    ["target not private", () => h.chats.set("dst", { id: "d", shortId: "dst", lineageId: "lin1", private: false }), 409, "copy_mismatch"],
    ["target trashed", () => h.trashed.add("d"), 409, "copy_mismatch"],
    ["target on another lineage", () => h.chats.set("dst", { id: "d", shortId: "dst", lineageId: "lin2", private: true }), 409, "copy_mismatch"],
    ["target has fewer messages", () => h.counts.set("d", 4), 409, "copy_mismatch"],
    ["target has MORE messages", () => h.counts.set("d", 6), 409, "copy_mismatch"],
    ["source already private", () => h.chats.set("src", { id: "s", shortId: "src", lineageId: "lin1", private: true }), 409, "copy_mismatch"],
    ["source too long", () => (h.chars = MAX_PRIVATE_TRANSCRIPT_CHARS + 1), 409, "too_long"],
    ["target unknown / foreign", () => h.chats.delete("dst"), 404, undefined],
    ["pass lapsed", () => (h.entitled = false), 403, "private_pass_lapsed"],
  ];
  for (const [name, arrange, status, code] of refusals) {
    it(`${name} → ${status}, nothing deleted`, async () => {
      arrange();
      const res = await go();
      expect(res.status).toBe(status);
      if (code) expect(((await res.json()) as { code?: string }).code).toBe(code);
      expect(h.hardDelete).not.toHaveBeenCalled();
    });
  }

  it("no originalVersion → 400, nothing deleted", async () => {
    const res = await go({ privateChatRef: "dst", deleteImages: false });
    expect(res.status).toBe(400);
    expect(h.hardDelete).not.toHaveBeenCalled();
  });

  it("the original changed since it was read (stale version) → 409 copy_mismatch", async () => {
    h.hardDelete.mockRejectedValue(new ChatChangedError());
    const res = await go();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe("copy_mismatch");
  });

  it("the original went between the checks and the delete → 404", async () => {
    h.hardDelete.mockResolvedValue({ deleted: false, images: { detached: 0, deleted: 0 } });
    expect((await go()).status).toBe(404);
  });

  it("a legal hold → the ONE generic 409 (never names the hold)", async () => {
    h.hardDelete.mockRejectedValue(new LegalHoldError("hardDeleteChat"));
    const res = await go();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "This action isn't available for this account right now.", code: "conflict" });
  });
});

describe("POST copy-to-normal", () => {
  const body = { title: "t", messages: [{ role: "user", content: "hi" }] };

  it("a private source → 201, a new normal chat", async () => {
    h.createCopy.mockResolvedValue({ id: "new" });
    const res = await copyToNormal(post(body), ctx("dst"));
    expect(res.status).toBe(201);
    expect(h.createCopy).toHaveBeenCalledWith("u1", { lineageId: "lin1", characterId: "card1" }, {
      title: "t",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(h.setNote).not.toHaveBeenCalled();
  });

  it("the author's note is carried to the copy", async () => {
    h.createCopy.mockResolvedValue({ id: "new" });
    h.setNote.mockResolvedValue({ id: "new", authorsNote: "note" });
    const res = await copyToNormal(post({ ...body, authorsNote: "note" }), ctx("dst"));
    expect(res.status).toBe(201);
    expect(h.setNote).toHaveBeenCalledWith("u1", "new", "note");
  });

  it("rate-limited → 429, nothing created", async () => {
    h.rateOk = false;
    const res = await copyToNormal(post(body), ctx("dst"));
    expect(res.status).toBe(429);
    expect(h.createCopy).not.toHaveBeenCalled();
  });

  it("a NORMAL source → 409 not_private, nothing created", async () => {
    const res = await copyToNormal(post(body), ctx("src"));
    expect(res.status).toBe(409);
    expect(h.createCopy).not.toHaveBeenCalled();
  });

  for (const [where, b] of [
    ["a message", { title: "t", messages: [{ role: "user", content: `x ${ENV}` }] }],
    ["a swipe", { title: "t", messages: [{ role: "character", content: "a", swipes: ["a", ENV] }] }],
    ["the title", { title: ENV.slice(0, 100), messages: [{ role: "user", content: "hi" }] }],
    ["the note", { title: "t", authorsNote: ENV, messages: [{ role: "user", content: "hi" }] }],
  ] as const) {
    it(`an envelope in ${where} → 400, nothing created`, async () => {
      const res = await copyToNormal(post(b), ctx("dst"));
      expect(res.status).toBe(400);
      expect(h.createCopy).not.toHaveBeenCalled();
    });
  }
});
