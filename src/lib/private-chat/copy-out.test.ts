// "Copy into a normal chat" and the publish transcript: plaintext goes to ONE
// route, carries swipes/hidden/title, and unreadable messages are refused
// unless the caller says to skip them.

import { describe, expect, it } from "vitest";
import type { Message } from "@/lib/chat/chat-message";
import { chatCopyToNormalApi, chatSessionApi } from "@/lib/api-urls";
import { bytesToBase64, type TextBinding } from "@/lib/private-chat/crypto";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX, ENVELOPE_VERSION } from "@/lib/private-chat/envelope";
import { copyToNormal, type CopyOutDeps } from "@/lib/private-chat/copy-out";
import { publishTranscriptFor } from "@/lib/private-chat/publish-transcript";

const REF = "priv9";

function seal(binding: TextBinding, text: string): string {
  const body = new TextEncoder().encode(JSON.stringify({ binding, text }));
  const bytes = new Uint8Array(ENVELOPE_MIN_BYTES + body.length);
  bytes[0] = ENVELOPE_VERSION;
  bytes.set(body, ENVELOPE_MIN_BYTES);
  return ENVELOPE_PREFIX + bytesToBase64(bytes);
}
const open = async (binding: TextBinding, envelope: string) => {
  const raw = Uint8Array.from(atob(envelope.slice(ENVELOPE_PREFIX.length)), (c) => c.charCodeAt(0)).slice(ENVELOPE_MIN_BYTES);
  const parsed = JSON.parse(new TextDecoder().decode(raw)) as { binding: TextBinding; text: string };
  if (JSON.stringify(parsed.binding) !== JSON.stringify(binding)) throw new Error("wrong binding");
  return parsed.text;
};

function harness(stored: unknown) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const deps: CopyOutDeps = {
    get: async (url) => {
      calls.push({ method: "GET", url, body: undefined });
      return stored;
    },
    send: async (method, url, body) => {
      calls.push({ method, url, body });
      return { chat: { id: "normal1" } };
    },
    openerFor: async (ref, wrapped) => {
      expect([ref, wrapped]).toEqual([REF, "wdek"]);
      return open;
    },
  };
  return { deps, calls };
}

const mb = (id: string): TextBinding => ({ chatRef: REF, kind: "message", messageId: id });
const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ID3 = "33333333-3333-4333-8333-333333333333";

function storedChat({ broken = false } = {}) {
  return {
    chat: {
      title: seal({ chatRef: REF, kind: "title" }, "My title"),
      authorsNote: seal({ chatRef: REF, kind: "note" }, "My note"),
      wrappedDek: "wdek",
      messages: [
        { id: ID1, role: "character", content: seal(mb(ID1), "B"), swipes: [seal(mb(ID1), "A"), seal(mb(ID1), "B")], swipe_id: 1 },
        { id: ID2, role: "user", content: seal(mb(ID2), "aside"), hidden: true },
        { id: ID3, role: "user", content: broken ? seal(mb("other"), "x") : seal(mb(ID3), "hi") },
      ],
    },
  };
}

describe("copyToNormal", () => {
  it("decrypts and posts plaintext ONLY to chatCopyToNormalApi, with swipes, hidden, title and note", async () => {
    const h = harness(storedChat());
    const r = await copyToNormal(h.deps, { chatRef: REF });
    expect(r).toEqual({ ok: true, chatRef: "normal1" });
    expect(h.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${chatSessionApi(REF)}`, `POST ${chatCopyToNormalApi(REF)}`]);
    expect(h.calls[1]?.body).toEqual({
      title: "My title",
      authorsNote: "My note",
      messages: [
        { role: "character", content: "B", swipes: ["A", "B"], swipeId: 1 },
        { role: "user", content: "aside", hidden: true },
        { role: "user", content: "hi" },
      ],
    });
  });

  it("refuses on an unreadable message, naming the count; skips only when told", async () => {
    const h = harness(storedChat({ broken: true }));
    const r = await copyToNormal(h.deps, { chatRef: REF });
    expect(r).toMatchObject({ ok: false, code: "unreadable", unreadable: 1 });
    expect(h.calls.filter((c) => c.method === "POST")).toHaveLength(0);

    const s = await copyToNormal(h.deps, { chatRef: REF, skipUnreadable: true });
    expect(s.ok).toBe(true);
    const body = h.calls.find((c) => c.method === "POST")?.body as { messages: unknown[] };
    expect(body.messages).toHaveLength(2);
  });

  it("uses the room's decrypted state without re-reading", async () => {
    const h = harness(null);
    const messages: Message[] = [
      { id: ID1, role: "user", content: "x" },
      { id: ID2, role: "character", content: "" },
    ];
    const r = await copyToNormal(h.deps, { chatRef: REF, decrypted: { messages, undecryptable: new Set([ID2]), title: null } });
    expect(r).toMatchObject({ ok: false, unreadable: 1 });
    const s = await copyToNormal(h.deps, {
      chatRef: REF,
      skipUnreadable: true,
      decrypted: { messages, undecryptable: new Set([ID2]), title: null },
    });
    expect(s.ok).toBe(true);
    expect(h.calls.map((c) => c.method)).toEqual(["POST"]);
    expect(h.calls[0]?.body).toEqual({ title: "", messages: [{ role: "user", content: "x" }] });
  });
});

describe("publishTranscriptFor", () => {
  it("mirrors publishChat's freeze: visible only, active swipe, in order", () => {
    const messages: Message[] = [
      { id: "a", role: "character", content: "second", swipes: ["first", "second"], swipeId: 1 },
      { id: "b", role: "user", content: "hidden one", hidden: true },
      { id: "c", role: "user", content: "shown" },
      { id: "d", role: "character", content: "" },
    ];
    expect(publishTranscriptFor(messages, new Set(["d"]))).toEqual([
      { role: "character", content: "second" },
      { role: "user", content: "shown" },
    ]);
  });
});
