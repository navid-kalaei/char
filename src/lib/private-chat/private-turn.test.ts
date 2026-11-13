// The private turn's SEQUENCING, with fake seal/open and a fake network: what
// is stored (as an envelope) before what, what is sent to the model (plaintext
// only), and what survives a failure. Real WebCrypto is crypto.test.ts's job.

import { describe, expect, it, vi } from "vitest";
import type { Message } from "@/lib/chat/chat-message";
import type { PrivateBudget } from "@/lib/chat/private-chat";
import { characterChatsApi, chatSessionApi, privateChatMessagesApi } from "@/lib/api-urls";
import { ApiError } from "@/lib/api-client";
import { base64ToBytes, bytesToBase64, type TextBinding } from "@/lib/private-chat/crypto";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX, ENVELOPE_VERSION, isEnvelope } from "@/lib/private-chat/envelope";
import {
  buildTranscript,
  createPrivateChat,
  decryptMessages,
  flushPending,
  runPrivateTurn,
  trimTranscript,
  type PrivateTurnRequest,
  type Send,
  type TurnDeps,
} from "@/lib/private-chat/private-turn";

// ── fakes ──────────────────────────────────────────────────────────────────

/** A well-formed `enc:v2:` envelope whose "ciphertext" is the JSON of
 *  {binding, text} — so a test can open it and check what it was bound to. */
async function fakeSeal(binding: TextBinding, text: string): Promise<string> {
  const body = new TextEncoder().encode(JSON.stringify({ binding, text }));
  const bytes = new Uint8Array(ENVELOPE_MIN_BYTES + body.length);
  bytes[0] = ENVELOPE_VERSION;
  bytes.set(body, ENVELOPE_MIN_BYTES);
  return ENVELOPE_PREFIX + bytesToBase64(bytes);
}
async function fakeOpen(binding: TextBinding, envelope: string): Promise<string> {
  if (!isEnvelope(envelope)) throw new Error("not an envelope");
  const raw = base64ToBytes(envelope.slice(ENVELOPE_PREFIX.length)).slice(ENVELOPE_MIN_BYTES);
  const parsed = JSON.parse(new TextDecoder().decode(raw)) as { binding: TextBinding; text: string };
  if (JSON.stringify(parsed.binding) !== JSON.stringify(binding)) throw new Error("wrong binding");
  return parsed.text;
}

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown>;
}

const CHAT = "cht1";
const MSG_URL = privateChatMessagesApi(CHAT);
const PATCH_URL = chatSessionApi(CHAT);
const BUDGET: PrivateBudget = {
  model: "m",
  contextWindow: 8000,
  inputBudgetTokens: 1000,
  charsPerTokenCeiling: 8,
  maxTranscriptMessages: 5000,
  maxTranscriptChars: 1_000_000,
};

function harness({
  reply = "A reply.",
  failSend = () => false,
  budget = BUDGET,
}: {
  reply?: string | null;
  failSend?: (call: Call) => boolean;
  budget?: PrivateBudget | null;
} = {}) {
  const log: string[] = [];
  const calls: Call[] = [];
  const turns: PrivateTurnRequest[] = [];
  let n = 0;
  const send: Send = async (method, url, body) => {
    const call = { method, url, body: body as Record<string, unknown> };
    calls.push(call);
    log.push(`${method} ${url}`);
    if (failSend(call)) throw new ApiError(500, "down");
    return { ok: true };
  };
  const deps: TurnDeps = {
    seal: fakeSeal,
    send,
    newId: () => `00000000-0000-4000-8000-00000000000${++n}`,
    budget: async () => budget,
    stream: async (body) => {
      log.push("STREAM");
      turns.push(body);
      return reply;
    },
  };
  return { deps, log, calls, turns };
}

/** Every text field the server stores, from every recorded write. */
function storedTexts(calls: Call[]): string[] {
  const out: string[] = [];
  for (const { url, body } of calls) {
    if (url === MSG_URL) {
      for (const m of body.messages as { content: string; swipes?: string[] }[]) {
        out.push(m.content, ...(m.swipes ?? []));
      }
    } else if (url === PATCH_URL) {
      const b = body as {
        editContent?: string;
        addSwipe?: { content: string };
        setSwipes?: { swipes: string[] };
        title?: string;
        authorsNote?: string;
      };
      if (b.editContent !== undefined) out.push(b.editContent);
      if (b.addSwipe) out.push(b.addSwipe.content);
      if (b.setSwipes) out.push(...b.setSwipes.swipes);
      // A title / note may be "" (cleared — no text written).
      if (b.title) out.push(b.title);
      if (b.authorsNote) out.push(b.authorsNote);
    }
  }
  return out;
}

const msg = (id: string, role: Message["role"], content: string, extra: Partial<Message> = {}): Message =>
  ({ id, role, content, ...extra });

const history: Message[] = [
  msg("a0000000-0000-4000-8000-000000000001", "character", "The lamp turns."),
  msg("a0000000-0000-4000-8000-000000000002", "user", "Hello."),
  msg("a0000000-0000-4000-8000-000000000003", "character", "Evening, keeper."),
];
const NONE = new Set<string>();
const USER_ID = "b0000000-0000-4000-8000-000000000009";

const send = (deps: TurnDeps, hist = history, extra: { note?: string; undecryptable?: Set<string> } = {}) =>
  runPrivateTurn(deps, {
    chatRef: CHAT,
    history: hist,
    undecryptable: extra.undecryptable ?? NONE,
    note: extra.note ?? "",
    plan: { mode: "reply", newUser: { id: USER_ID, text: "Is the light still on?", deriveTitle: false } },
  });

// ── send ───────────────────────────────────────────────────────────────────

describe("send (mode: reply with a new user message)", () => {
  it("stores the user message — sealed under its own id — BEFORE the turn, then the reply after it", async () => {
    const h = harness();
    const result = await send(h.deps);
    expect(h.log).toEqual([`POST ${MSG_URL}`, "STREAM", `POST ${MSG_URL}`]);
    const [userWrite, replyWrite] = h.calls;
    const user = (userWrite?.body.messages as { id: string; role: string; content: string }[])[0];
    expect(user?.id).toBe(USER_ID);
    expect(user?.role).toBe("user");
    expect(isEnvelope(user?.content)).toBe(true);
    expect(await fakeOpen({ chatRef: CHAT, kind: "message", messageId: USER_ID }, user?.content ?? "")).toBe(
      "Is the light still on?",
    );
    // The reply is sealed under the id the turn announced, and stored after it.
    expect(result.kind).toBe("saved");
    const replyId = h.turns[0]?.replyMessageId;
    expect(replyId).toBeDefined();
    const reply = (replyWrite?.body.messages as { id: string; content: string }[])[0];
    expect(reply?.id).toBe(replyId);
    expect(await fakeOpen({ chatRef: CHAT, kind: "message", messageId: replyId ?? "" }, reply?.content ?? "")).toBe(
      "A reply.",
    );
  });

  it("does not call the turn when the user message cannot be stored", async () => {
    const h = harness({ failSend: (c) => c.url === MSG_URL });
    const result = await send(h.deps);
    expect(result.kind).toBe("user_not_stored");
    expect(h.log).toEqual([`POST ${MSG_URL}`]);
    expect(h.turns).toHaveLength(0);
  });

  it("sends the decrypted room as PLAINTEXT, ending on the new message, with the note", async () => {
    const h = harness();
    await send(h.deps, history, { note: "She is afraid of the dark." });
    const turn = h.turns[0];
    expect(turn?.mode).toBe("reply");
    expect(turn?.authorsNote).toBe("She is afraid of the dark.");
    expect(turn?.transcript).toEqual([
      { role: "character", content: "The lamp turns." },
      { role: "user", content: "Hello." },
      { role: "character", content: "Evening, keeper." },
      { role: "user", content: "Is the light still on?" },
    ]);
  });

  it("derives, seals and stores the title from the first user message", async () => {
    const h = harness();
    const result = await runPrivateTurn(h.deps, {
      chatRef: CHAT,
      history: history.slice(0, 1),
      undecryptable: NONE,
      note: "",
      plan: { mode: "reply", newUser: { id: USER_ID, text: "*waves* Hello there", deriveTitle: true } },
    });
    const titleWrite = h.calls.find((c) => c.url === PATCH_URL && "title" in c.body);
    expect(await fakeOpen({ chatRef: CHAT, kind: "title" }, String(titleWrite?.body.title))).toBe("waves Hello there");
    expect("title" in result && result.title).toBe("waves Hello there");
  });

  it("a failed reply store keeps the text; the retry re-runs ONLY the store", async () => {
    let storeDown = true;
    const h = harness({ failSend: (c) => storeDown && c.url === MSG_URL && h.calls.length > 1 });
    const result = await send(h.deps);
    expect(result).toMatchObject({ kind: "reply_not_saved", text: "A reply.", write: "append" });
    if (result.kind !== "reply_not_saved") throw new Error("unreachable");

    // The room: the stored history, the user message, and the unsaved reply.
    const room = [
      ...history,
      msg(USER_ID, "user", "Is the light still on?"),
      msg(result.replyId, "character", result.text),
    ];
    storeDown = false;
    const before = h.calls.length;
    const flushed = await flushPending(h.deps, CHAT, room, new Map([[result.replyId, "append"]]));
    expect(flushed).toEqual({ saved: [result.replyId], failed: null, error: null });
    expect(h.turns).toHaveLength(1); // the model was not asked again
    const retry = h.calls.slice(before);
    expect(retry.map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${MSG_URL}`]);
    const stored = (retry[0]?.body.messages as { id: string; content: string }[])[0];
    expect(stored?.id).toBe(result.replyId);
    expect(await fakeOpen({ chatRef: CHAT, kind: "message", messageId: result.replyId }, stored?.content ?? "")).toBe(
      "A reply.",
    );
  });

  it("a retry whose earlier attempt did land (409 message_id_conflict) counts as saved", async () => {
    const conflict: Send = async () => {
      throw new ApiError(409, "exists", "message_id_conflict");
    };
    const room = [msg(USER_ID, "user", "hi")];
    const flushed = await flushPending({ seal: fakeSeal, send: conflict }, CHAT, room, new Map([[USER_ID, "append"]]));
    expect(flushed.saved).toEqual([USER_ID]);
    expect(flushed.failed).toBeNull();
  });

  it("no reply (the stream failed) stores nothing after the user message", async () => {
    const h = harness({ reply: null });
    const result = await send(h.deps);
    expect(result.kind).toBe("no_reply");
    expect(h.log).toEqual([`POST ${MSG_URL}`, "STREAM"]);
  });
});

// ── the other modes ────────────────────────────────────────────────────────

describe("swipe, continue, regenerate", () => {
  it("swipe: the transcript drops the reply being re-rolled; the new text is added to THAT message, sealed with its binding", async () => {
    const h = harness({ reply: "Another evening." });
    const result = await runPrivateTurn(h.deps, {
      chatRef: CHAT,
      history,
      undecryptable: NONE,
      note: "",
      plan: { mode: "swipe" },
    });
    expect(result.kind).toBe("saved");
    const turn = h.turns[0];
    expect(turn?.mode).toBe("swipe");
    expect(turn?.transcript.at(-1)).toEqual({ role: "user", content: "Hello." });
    expect(turn?.transcript).toHaveLength(2);
    const lastId = (history[2] as Message).id ?? "";
    expect(turn?.replyMessageId).toBe(lastId);
    const patch = h.calls.at(-1);
    expect(patch?.url).toBe(PATCH_URL);
    const addSwipe = patch?.body.addSwipe as { index: number; content: string };
    expect(addSwipe.index).toBe(2);
    expect(await fakeOpen({ chatRef: CHAT, kind: "message", messageId: lastId }, addSwipe.content)).toBe(
      "Another evening.",
    );
  });

  it("continue: the stream's joined text replaces the message's content", async () => {
    const h = harness({ reply: "Evening, keeper. The tide is in." });
    await runPrivateTurn(h.deps, { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "continue" } });
    expect(h.turns[0]?.mode).toBe("continue");
    expect(h.turns[0]?.transcript.at(-1)).toEqual({ role: "character", content: "Evening, keeper." });
    const patch = h.calls.at(-1);
    expect(patch?.body.editIndex).toBe(2);
    const lastId = (history[2] as Message).id ?? "";
    expect(
      await fakeOpen({ chatRef: CHAT, kind: "message", messageId: lastId }, String(patch?.body.editContent)),
    ).toBe("Evening, keeper. The tide is in.");
  });

  it("regenerate (thread ends on a user turn): a reply under a fresh id, appended", async () => {
    const h = harness();
    const result = await runPrivateTurn(h.deps, {
      chatRef: CHAT,
      history: history.slice(0, 2),
      undecryptable: NONE,
      note: "",
      plan: { mode: "reply" },
    });
    expect(h.log).toEqual(["STREAM", `POST ${MSG_URL}`]);
    if (result.kind !== "saved") throw new Error(result.kind);
    expect((history[1] as Message).id).not.toBe(result.replyId);
  });

  it("a failed swipe store is retried as an idempotent setSwipes of the message's current set", async () => {
    const h = harness({ failSend: () => true });
    const result = await runPrivateTurn(h.deps, { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "swipe" } });
    expect(result).toMatchObject({ kind: "reply_not_saved", write: "swipes" });
    const lastId = (history[2] as Message).id ?? "";
    const ok = harness();
    const room = [...history.slice(0, 2), msg(lastId, "character", "Another.", { swipes: ["Evening, keeper.", "Another."], swipeId: 1 })];
    await flushPending(ok.deps, CHAT, room, new Map([[lastId, "swipes"]]));
    const set = ok.calls[0]?.body.setSwipes as { index: number; swipes: string[]; swipeId: number };
    expect(set.index).toBe(2);
    expect(set.swipeId).toBe(1);
    expect(set.swipes.every(isEnvelope)).toBe(true);
    expect(ok.turns).toHaveLength(0);
  });
});

// ── what leaves the browser ────────────────────────────────────────────────

describe("what leaves the browser", () => {
  it("every stored text is an envelope, and no transcript entry is one", async () => {
    const h = harness({ failSend: (c) => c.url === PATCH_URL && "addSwipe" in c.body });
    await send(h.deps);
    await runPrivateTurn(h.deps, {
      chatRef: CHAT,
      history: [...history.slice(0, 1), msg(USER_ID, "user", "first")],
      undecryptable: NONE,
      note: "a note",
      plan: { mode: "reply", newUser: { id: "c0000000-0000-4000-8000-000000000001", text: "second", deriveTitle: true } },
    });
    await runPrivateTurn(h.deps, { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "swipe" } });
    await runPrivateTurn(h.deps, { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "continue" } });
    await flushPending(h.deps, CHAT, history, new Map([[(history[2] as Message).id ?? "", "swipes"]]));

    const texts = storedTexts(h.calls);
    expect(texts.length).toBeGreaterThan(6);
    for (const t of texts) expect(isEnvelope(t)).toBe(true);
    for (const turn of h.turns) {
      for (const entry of turn.transcript) expect(entry.content).not.toContain(ENVELOPE_PREFIX);
      expect(turn.authorsNote ?? "").not.toContain(ENVELOPE_PREFIX);
    }
  });

  it("hidden messages are left out of the transcript", () => {
    const withHidden = [
      ...history.slice(0, 2),
      msg("a0000000-0000-4000-8000-000000000004", "user", "(ooc: ignore this)", { hidden: true }),
      history[2] as Message,
    ];
    const { transcript } = buildTranscript(withHidden, NONE, "reply");
    expect(transcript.map((t) => t.content)).toEqual(["The lamp turns.", "Hello.", "Evening, keeper."]);
  });

  it("an undecryptable message is skipped from the transcript and counted", async () => {
    const bad = (history[1] as Message).id ?? "";
    const h = harness();
    const result = await send(h.deps, history, { undecryptable: new Set([bad]) });
    expect(h.turns[0]?.transcript.map((t) => t.content)).toEqual([
      "The lamp turns.",
      "Evening, keeper.",
      "Is the light still on?",
    ]);
    expect(result).toMatchObject({ edge: { skipped: 1, dropped: 0 } });
  });
});

// ── index-addressed writes name their message ────────────────────────────

describe("messageId on every index-addressed PATCH", () => {
  /** Each PATCH that names an index also names the message, and its envelope
   *  opens under THAT message's binding. */
  async function checkPatches(calls: Call[]) {
    const patches = calls.filter((c) => c.url === PATCH_URL && !("title" in c.body));
    expect(patches.length).toBeGreaterThan(0);
    for (const { body } of patches) {
      const id = body.messageId;
      expect(typeof id).toBe("string");
      const binding = { chatRef: CHAT, kind: "message" as const, messageId: String(id) };
      const b = body as { editContent?: string; addSwipe?: { content: string }; setSwipes?: { swipes: string[] } };
      const texts = [b.editContent, b.addSwipe?.content, ...(b.setSwipes?.swipes ?? [])].filter(
        (t): t is string => t !== undefined,
      );
      expect(texts.length).toBeGreaterThan(0);
      for (const t of texts) await expect(fakeOpen(binding, t)).resolves.toBeTypeOf("string");
    }
  }

  it("swipe, continue and a swipe-set retry all send messageId", async () => {
    const h = harness();
    await runPrivateTurn(h.deps, { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "swipe" } });
    await runPrivateTurn(h.deps, { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "continue" } });
    const lastId = (history[2] as Message).id ?? "";
    await flushPending(h.deps, CHAT, history, new Map([[lastId, "content"]]));
    const swiped = [...history.slice(0, 2), msg(lastId, "character", "B", { swipes: ["A", "B"], swipeId: 1 })];
    await flushPending(h.deps, CHAT, swiped, new Map([[lastId, "swipes"]]));
    expect(h.calls.some((c) => c.url === PATCH_URL && "setSwipes" in c.body)).toBe(true);
    await checkPatches(h.calls);
    expect(h.calls.filter((c) => c.url === PATCH_URL).every((c) => c.body.messageId === lastId)).toBe(true);
  });

  it("message_moved (the chat changed elsewhere) is its own result, never a retryable 'not saved'", async () => {
    const h = harness({ failSend: (c) => c.url === PATCH_URL });
    const moved: Send = async (method, url, body) => {
      if (url === PATCH_URL) throw new ApiError(409, "moved", "message_moved");
      return h.deps.send(method, url, body);
    };
    const result = await runPrivateTurn(
      { ...h.deps, send: moved },
      { chatRef: CHAT, history, undecryptable: NONE, note: "", plan: { mode: "swipe" } },
    );
    expect(result.kind).toBe("message_moved");
  });
});

// ── trimming ───────────────────────────────────────────────────────────────

describe("trimming to the budget", () => {
  const long = (n: number, len: number) =>
    Array.from({ length: n }, (_, i) => ({ role: "user" as const, content: `${i}`.padEnd(len, ".") }));

  it("drops the OLDEST first and says how many", () => {
    const { transcript, dropped } = trimTranscript(long(5, 10), { chars: 30, messages: 100 });
    expect(dropped).toBe(2);
    expect(transcript.map((t) => t.content[0])).toEqual(["2", "3", "4"]);
  });

  it("honours the message cap and always keeps the newest", () => {
    expect(trimTranscript(long(5, 10), { chars: 1e9, messages: 2 }).dropped).toBe(3);
    const one = trimTranscript(long(3, 100), { chars: 10, messages: 100 });
    expect(one.transcript.map((t) => t.content[0])).toEqual(["2"]);
  });

  it("a turn trims to inputBudgetTokens × charsPerTokenCeiling (minus the note) and reports it", async () => {
    const tiny: PrivateBudget = { ...BUDGET, inputBudgetTokens: 4, charsPerTokenCeiling: 8 }; // 32 chars
    const h = harness({ budget: tiny });
    const result = await send(h.deps);
    // "Is the light still on?" (22) + "Evening, keeper." (16) > 32: only the newest fits.
    expect(h.turns[0]?.transcript).toEqual([{ role: "user", content: "Is the light still on?" }]);
    expect(result).toMatchObject({ edge: { dropped: 3 } });
  });

  it("a budget that could not load still caps at the wire ceilings (nothing dropped here)", async () => {
    const h = harness({ budget: null });
    const result = await send(h.deps);
    expect(h.turns[0]?.transcript).toHaveLength(4);
    expect(result).toMatchObject({ edge: { dropped: 0 } });
  });
});

// ── decrypting and starting ────────────────────────────────────────────────

describe("decryptMessages", () => {
  it("opens messages and swipes; one that fails is a placeholder in place, listed, never ciphertext", async () => {
    const id1 = "d0000000-0000-4000-8000-000000000001";
    const id2 = "d0000000-0000-4000-8000-000000000002";
    const b1 = { chatRef: CHAT, kind: "message" as const, messageId: id1 };
    const s0 = await fakeSeal(b1, "Hi.");
    const s1 = await fakeSeal(b1, "Hello.");
    const wrongBinding = await fakeSeal({ chatRef: "other", kind: "message", messageId: id2 }, "secret");
    const out = await decryptMessages(
      CHAT,
      [
        { id: id1, role: "character", content: s1, swipes: [s0, s1], swipeId: 1, at: 5 },
        { id: id2, role: "user", content: wrongBinding },
      ],
      fakeOpen,
    );
    expect(out.messages[0]).toMatchObject({ content: "Hello.", swipes: ["Hi.", "Hello."], swipeId: 1, at: 5 });
    expect(out.messages[1]).toMatchObject({ role: "user", content: "" });
    expect((out.messages[1] as Message).id).toBe(id2);
    expect(out.undecryptable).toEqual([id2]);
  });

  it("works in batches, yielding between them, and stops when aborted", async () => {
    const stored = await Promise.all(
      Array.from({ length: 5 }, async (_, i) => {
        const id = `e0000000-0000-4000-8000-00000000000${i}`;
        return { id, role: "user" as const, content: await fakeSeal({ chatRef: CHAT, kind: "message", messageId: id }, `m${i}`) };
      }),
    );
    const pause = vi.fn(async () => {});
    const out = await decryptMessages(CHAT, stored, fakeOpen, { batch: 2, pause });
    expect(out.messages.map((m) => m.content)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
    expect(pause).toHaveBeenCalledTimes(2);

    const ctrl = new AbortController();
    const aborting = decryptMessages(CHAT, stored, fakeOpen, {
      batch: 2,
      signal: ctrl.signal,
      pause: async () => ctrl.abort(),
    });
    await expect(aborting).rejects.toBeDefined();
  });
});

describe("createPrivateChat", () => {
  const seed = { firstMessage: "The lamp turns.", alternateGreetings: ["Rain again.", " "] };

  it("creates with a wrapped key, then stores the opener sealed under the RESPONSE's key, greetings as swipes", async () => {
    const calls: Call[] = [];
    const sealerFor = vi.fn(async () => fakeSeal);
    const deps = {
      send: (async (method, url, body) => {
        calls.push({ method, url, body: body as Record<string, unknown> });
        if (url === characterChatsApi("char1")) {
          return { chat: { id: "newref", private: true, wrappedDek: "enc:v2:reused" }, seed };
        }
        return { appended: 1 };
      }) satisfies Send,
      newId: () => "f0000000-0000-4000-8000-000000000001",
      newWrappedDek: async () => "enc:v2:mine",
      sealerFor,
    };
    const out = await createPrivateChat(deps, { characterRef: "char1", cardId: "card9" });
    expect(out).toEqual({ chatRef: "newref", openerStored: true });
    expect(calls[0]?.body).toEqual({ action: "new", private: true, wrappedDek: "enc:v2:mine", cardId: "card9" });
    // An empty private draft may be reused: its OWN key opens it.
    expect(sealerFor).toHaveBeenCalledWith("newref", "enc:v2:reused");
    expect(calls[1]?.url).toBe(privateChatMessagesApi("newref"));
    const [opener] = calls[1]?.body.messages as { content: string; swipes: string[]; swipeId: number }[];
    expect(opener?.swipes).toHaveLength(2);
    expect(opener?.content).toBe(opener?.swipes[0]);
    const binding = { chatRef: "newref", kind: "message" as const, messageId: "f0000000-0000-4000-8000-000000000001" };
    expect(await Promise.all((opener?.swipes ?? []).map((s) => fakeOpen(binding, s)))).toEqual([
      "The lamp turns.",
      "Rain again.",
    ]);
  });

  it("resolves {{char}} / {{user}} in the opener AND its alternates before sealing", async () => {
    const sent: Call[] = [];
    const deps = {
      send: (async (method, url, body) => {
        sent.push({ method, url, body: body as Record<string, unknown> });
        if (url === characterChatsApi("char1")) {
          return {
            chat: { id: "newref", private: true, wrappedDek: "enc:v2:k" },
            seed: { firstMessage: "{{char}} waves at {{user}}.", alternateGreetings: ["{{user}}? It's {{char}}."] },
          };
        }
        return { appended: 1 };
      }) satisfies Send,
      newId: () => "f0000000-0000-4000-8000-000000000003",
      newWrappedDek: async () => "enc:v2:k",
      sealerFor: async () => fakeSeal,
      names: { charName: "Sander", userName: "Nav" },
    };
    await createPrivateChat(deps, { characterRef: "char1" });
    const [opener] = sent[1]?.body.messages as { swipes: string[] }[];
    const binding = { chatRef: "newref", kind: "message" as const, messageId: "f0000000-0000-4000-8000-000000000003" };
    expect(await Promise.all((opener?.swipes ?? []).map((t) => fakeOpen(binding, t)))).toEqual([
      "Sander waves at Nav.",
      "Nav? It's Sander.",
    ]);
  });

  it("an opener that fails to store still returns the (valid, empty) chat", async () => {
    const deps = {
      send: (async (_m, url) => {
        if (url === characterChatsApi("char1")) return { chat: { id: "newref", private: true, wrappedDek: "enc:v2:k" }, seed };
        throw new ApiError(500, "down");
      }) satisfies Send,
      newId: () => "f0000000-0000-4000-8000-000000000002",
      newWrappedDek: async () => "enc:v2:k",
      sealerFor: async () => fakeSeal,
    };
    expect(await createPrivateChat(deps, { characterRef: "char1" })).toEqual({ chatRef: "newref", openerStored: false });
  });

  it("refuses a response that is not a private chat with a key", async () => {
    const deps = {
      send: (async () => ({ chat: { id: "x", private: false, wrappedDek: null } })) satisfies Send,
      newId: () => "x",
      newWrappedDek: async () => "enc:v2:k",
      sealerFor: async () => fakeSeal,
    };
    await expect(createPrivateChat(deps, { characterRef: "char1" })).rejects.toThrow();
  });
});
