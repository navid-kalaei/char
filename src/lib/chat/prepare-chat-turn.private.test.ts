// Slice 2 — a PRIVATE turn is composed from the browser's transcript, never from
// stored rows: the chat is read as metadata only, nothing is appended, and the
// stored (encrypted) author's note never becomes the prompt's note — the
// browser's decrypted one does. Everything prepareChatTurn reads is stubbed;
// what is asserted is which inputs reach the composer's context.

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";

const ENV = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: ENVELOPE_MIN_BYTES - 1 }, (_, i) => i)));

const h = vi.hoisted(() => ({
  readFull: vi.fn(),
  readMeta: vi.fn(),
  append: vi.fn(),
  entitled: vi.fn(),
}));

vi.mock("@/lib/auth/current-user", () => ({
  accountDisplayName: () => Promise.resolve("Navi"),
  getSession: () => Promise.resolve(null),
  isActiveAdmin: () => false,
}));
vi.mock("@/lib/billing/chat-rate-limit", () => ({ checkChatRateLimit: () => Promise.resolve({ ok: true }) }));
vi.mock("@/lib/characters/characters", () => {
  // The card itself happens to hold an envelope-shaped string: card text is the
  // server's own input, not the browser's, and must never block a private turn.
  const character = {
    cardId: "card1",
    name: "Vossin",
    deleted: false,
    sampling: undefined,
    description: "A cipher clerk. Her notebook reads enc:v2:AgABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhsc",
  };
  return {
    getCharacterById: () => Promise.resolve(character),
    getCharacterSnapshot: () => Promise.resolve(character),
  };
});
vi.mock("@/lib/chat/chats", () => ({
  appendMessage: h.append,
  readChatById: h.readFull,
  readChatMetaById: h.readMeta,
}));
vi.mock("@/lib/lorebooks/lorebooks", () => ({
  lorebookByRef: () => Promise.resolve(null),
  lorebooksForCharacter: () => Promise.resolve([]),
  mergePersonaLorebook: () => ({ lorebooks: [] }),
}));
vi.mock("@/lib/personas/personas", () => ({ getActivePersona: () => Promise.resolve(null) }));
vi.mock("@/lib/settings/settings", () => ({
  readEffectiveSettings: () =>
    Promise.resolve({
      authorsNote: "",
      memoryEnabled: true,
      connection: { source: "openrouter", model: "some/model", temperature: 1, topP: 1 },
    }),
}));
vi.mock("@/lib/achievements/unlock", () => ({ unlockAchievement: () => Promise.resolve() }));
vi.mock("@/lib/report-error", () => ({ reportError: () => {} }));
// The Privacy Pass gate (lib/privacy/entitlement.ts): the predicate is stubbed,
// the refusal is the real one.
vi.mock("@/lib/privacy/entitlement", async (orig) => ({
  ...(await orig<typeof import("@/lib/privacy/entitlement")>()),
  privateChatsEntitled: h.entitled,
}));

import { prepareChatTurn } from "@/lib/chat/prepare-chat-turn";

const privateChat = {
  id: "c1",
  lineageId: "lin1",
  characterId: "card1",
  private: true,
  // What a private chat stores: ciphertext, never to be composed.
  authorsNote: ENV,
  messages: [],
};

function post(body: unknown): Request {
  return new Request("http://test/api/chats/ref1/messages", { method: "POST", body: JSON.stringify(body) });
}

describe("prepareChatTurn — a private turn", () => {
  beforeEach(() => {
    h.readFull.mockReset();
    h.readMeta.mockReset().mockResolvedValue(privateChat);
    h.append.mockReset();
    h.entitled.mockReset().mockResolvedValue(true);
  });

  it("a lapsed Privacy Pass refuses EVERY turn mode → 403 private_pass_lapsed, nothing appended", async () => {
    h.entitled.mockResolvedValue(false);
    const transcript = [
      { role: "user", content: "Go on." },
      { role: "character", content: "The door creaked" },
    ];
    for (const mode of ["reply", "swipe", "continue"]) {
      const prep = await prepareChatTurn(post({ transcript, mode }), "u1", "c1", true);
      expect(prep.ok).toBe(false);
      if (!prep.ok) {
        expect(prep.response.status).toBe(403);
        expect(((await prep.response.json()) as { code: string }).code).toBe("private_pass_lapsed");
      }
    }
    expect(h.entitled).toHaveBeenCalledWith("u1");
    expect(h.append).not.toHaveBeenCalled();
  });

  it("an entitled user passes the gate (the wallet reserve — and its insufficient_credit — comes later, in runTurn)", async () => {
    const prep = await prepareChatTurn(post({ transcript: [{ role: "user", content: "hi" }], mode: "reply" }), "u1", "c1", true);
    expect(prep.ok).toBe(true);
    expect(h.entitled).toHaveBeenCalledTimes(1);
  });

  it("a NORMAL chat never consults the pass", async () => {
    h.entitled.mockResolvedValue(false);
    h.readFull.mockResolvedValue({ ...privateChat, private: false, authorsNote: "", messages: [] });
    // The rest of a normal turn isn't stubbed here; only the gate is asserted.
    await prepareChatTurn(post({ message: "hello" }), "u1", "c1", false).catch(() => undefined);
    expect(h.entitled).not.toHaveBeenCalled();
  });

  it("composes from the transcript; reads metadata only; appends nothing", async () => {
    const transcript = [
      { role: "character", content: "Hello, traveller." },
      { role: "user", content: "Hi." },
    ];
    const prep = await prepareChatTurn(post({ transcript, mode: "reply" }), "u1", "c1", true);
    if (!prep.ok) throw new Error("expected ok");
    expect(prep.ctx.history.map((m) => m.content)).toEqual(["Hello, traveller.", "Hi."]);
    expect(h.readMeta).toHaveBeenCalledTimes(1);
    expect(h.readFull).not.toHaveBeenCalled();
    expect(h.append).not.toHaveBeenCalled();
  });

  it("the STORED (encrypted) note never becomes the prompt's note; the browser's decrypted one does", async () => {
    const transcript = [{ role: "user", content: "Hi." }];
    const without = await prepareChatTurn(post({ transcript, mode: "reply" }), "u1", "c1", true);
    if (!without.ok) throw new Error("expected ok");
    expect(without.ctx.settings.authorsNote).toBe("");
    const withNote = await prepareChatTurn(post({ transcript, mode: "reply", authorsNote: "Keep it short." }), "u1", "c1", true);
    if (!withNote.ok) throw new Error("expected ok");
    expect(withNote.ctx.settings.authorsNote).toBe("Keep it short.");
  });

  it("continue extends the transcript's last character message; swipe slices nothing", async () => {
    const transcript = [
      { role: "user", content: "Go on." },
      { role: "character", content: "The door creaked" },
    ];
    const cont = await prepareChatTurn(post({ transcript, mode: "continue" }), "u1", "c1", true);
    if (!cont.ok) throw new Error("expected ok");
    expect(cont.ctx.continueTurn).toBe(true);
    expect(cont.ctx.continueBase?.content).toBe("The door creaked");
    const swipe = await prepareChatTurn(post({ transcript: transcript.slice(0, 1), mode: "swipe" }), "u1", "c1", true);
    if (!swipe.ok) throw new Error("expected ok");
    expect(swipe.ctx.history).toHaveLength(1);
  });

  it("continue on a transcript that ends on the user → 400", async () => {
    const prep = await prepareChatTurn(post({ transcript: [{ role: "user", content: "x" }], mode: "continue" }), "u1", "c1", true);
    expect(prep.ok).toBe(false);
    if (!prep.ok) expect(prep.response.status).toBe(400);
  });

  it("the normal body on a private chat → 400, nothing read or appended", async () => {
    const prep = await prepareChatTurn(post({ message: "plaintext to store" }), "u1", "c1", true);
    expect(prep.ok).toBe(false);
    if (!prep.ok) expect(prep.response.status).toBe(400);
    expect(h.append).not.toHaveBeenCalled();
  });

  it("the private body on a normal chat → 400", async () => {
    const prep = await prepareChatTurn(post({ transcript: [{ role: "user", content: "x" }], mode: "reply" }), "u1", "c1", false);
    expect(prep.ok).toBe(false);
    if (!prep.ok) expect(prep.response.status).toBe(400);
  });

  it("ciphertext in the browser's transcript or note → 400 ciphertext_in_prompt", async () => {
    for (const body of [
      { transcript: [{ role: "user", content: `look: ${ENV}` }], mode: "reply" },
      { transcript: [{ role: "user", content: "hi" }], mode: "reply", authorsNote: ENV },
    ]) {
      const prep = await prepareChatTurn(post(body), "u1", "c1", true);
      expect(prep.ok).toBe(false);
      if (!prep.ok) {
        expect(prep.response.status).toBe(400);
        expect(((await prep.response.json()) as { code: string }).code).toBe("ciphertext_in_prompt");
      }
    }
  });

  it("a card that contains an envelope-shaped string does NOT block the turn", async () => {
    const prep = await prepareChatTurn(post({ transcript: [{ role: "user", content: "hi" }], mode: "reply" }), "u1", "c1", true);
    expect(prep.ok).toBe(true);
    if (prep.ok) expect(prep.ctx.character.description).toContain("enc:v2:");
  });

  it("the row says NOT private while the route said private → 409, nothing appended", async () => {
    h.readMeta.mockResolvedValue({ ...privateChat, private: false, authorsNote: "" });
    const prep = await prepareChatTurn(post({ transcript: [{ role: "user", content: "x" }], mode: "reply" }), "u1", "c1", true);
    expect(prep.ok).toBe(false);
    if (!prep.ok) expect(prep.response.status).toBe(409);
    expect(h.append).not.toHaveBeenCalled();
  });
});
