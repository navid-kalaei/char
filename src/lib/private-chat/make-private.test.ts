// "Make private" SEQUENCING with fake seal/open and a fake server: the finalize
// is sent only after a full verification, the private routes only ever see
// envelopes, and a retry resumes without duplicating. Real WebCrypto is
// crypto.test.ts's job.

import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "@/lib/api-client";
import { characterChatsApi, chatMakePrivateApi, chatSessionApi, privateChatMessagesApi } from "@/lib/api-urls";
import { base64ToBytes, bytesToBase64, type TextBinding } from "@/lib/private-chat/crypto";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX, ENVELOPE_VERSION, isEnvelope } from "@/lib/private-chat/envelope";
import {
  discardCopy,
  newMakePrivateRun,
  nextBatchEnd,
  runMakePrivate,
  type MakePrivateDeps,
} from "@/lib/private-chat/make-private";

// ── fakes ──────────────────────────────────────────────────────────────────

/** An `enc:v2:` envelope whose "ciphertext" is base64 JSON of {binding, text}:
 *  the plaintext never appears verbatim in a request body. */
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

const ORIG = "orig1";
const COPY = "priv1";
const CHAR = "char1";

interface WireMsg {
  id?: string;
  role: "user" | "character";
  content: string;
  swipes?: string[];
  swipe_id?: number;
  hidden?: boolean;
}
interface Call {
  method: string;
  url: string;
  body: unknown;
}

function original(): WireMsg[] {
  return [
    { role: "character", content: "SECRET-opener-b", swipes: ["SECRET-opener-a", "SECRET-opener-b"], swipe_id: 1 },
    { role: "user", content: "SECRET-hello" },
    { role: "character", content: "SECRET-hidden-aside", hidden: true },
    { role: "user", content: "SECRET-again" },
  ];
}
const SECRETS = ["SECRET-opener-a", "SECRET-opener-b", "SECRET-hello", "SECRET-hidden-aside", "SECRET-again", "SECRET-title", "SECRET-note"];

/** A fake server: the original (plaintext) and the private copy it stores. */
function harness({
  messages = original(),
  eligible = true,
  fail = (): Error | null => null,
  tamper = (_stored: WireMsg[]) => {},
  replyTokensOverride = null,
}: {
  messages?: WireMsg[];
  eligible?: boolean;
  fail?: (call: Call) => Error | null;
  tamper?: (stored: WireMsg[]) => void;
  replyTokensOverride?: number | null;
} = {}) {
  const calls: Call[] = [];
  const copy: { messages: WireMsg[]; title: string; authorsNote: string; replyTokens?: number | null; created: number } = {
    messages: [],
    title: "",
    authorsNote: "",
    created: 0,
  };
  const state = { unlocked: true, originalAlive: true, copyAlive: true, version: 3 };
  let ids = 0;
  const respond = (call: Call): unknown => {
    const failed = fail(call);
    if (failed) throw failed;
    const { method, url } = call;
    if (method === "GET" && url === chatMakePrivateApi(ORIG)) {
      return { eligible, ...(eligible ? {} : { reason: "private_pass_lapsed" }), messageCount: messages.length, imageCount: 0, blockedImageCount: 0, published: false };
    }
    if (method === "GET" && url === chatSessionApi(ORIG)) {
      if (!state.originalAlive) throw new ApiError(404, "Not found");
      return {
        chat: { title: "SECRET-title", authorsNote: "SECRET-note", replyTokensOverride, version: state.version, characterId: "card-7", private: false, messages },
      };
    }
    if (method === "POST" && url === characterChatsApi(CHAR)) {
      copy.created++;
      return { chat: { id: COPY, private: true, wrappedDek: "wrapped-from-server" }, seed: { firstMessage: "SEED", alternateGreetings: [] } };
    }
    if (method === "POST" && url === privateChatMessagesApi(COPY)) {
      const body = call.body as { messages: (WireMsg & { swipeId?: number })[] };
      if (body.messages.some((m) => copy.messages.some((s) => s.id === m.id))) {
        throw new ApiError(409, "exists", "message_id_conflict");
      }
      copy.messages.push(...body.messages.map(({ swipeId, ...m }) => ({ ...m, ...(swipeId !== undefined ? { swipe_id: swipeId } : {}) })));
      return { appended: body.messages.length };
    }
    if (method === "PATCH" && url === chatSessionApi(COPY)) {
      // Like the real route: ONE field per PATCH (it applies the first and returns).
      const body = call.body as { title?: string; authorsNote?: string; replyTokens?: number | null };
      if (Object.keys(body).length !== 1) throw new ApiError(400, "one field per PATCH");
      if (body.title !== undefined) copy.title = body.title;
      if (body.authorsNote !== undefined) copy.authorsNote = body.authorsNote;
      if (body.replyTokens !== undefined) copy.replyTokens = body.replyTokens;
      return { ok: true };
    }
    if (method === "GET" && url === chatSessionApi(COPY)) {
      if (!state.copyAlive) throw new ApiError(404, "Not found");
      const stored = structuredClone(copy.messages);
      tamper(stored);
      return { chat: { title: copy.title, authorsNote: copy.authorsNote, version: 0, private: true, messages: stored } };
    }
    if (method === "POST" && url === chatMakePrivateApi(ORIG)) {
      if (!state.originalAlive) throw new ApiError(404, "Not found");
      state.originalAlive = false;
      return { ok: true, images: { detached: 1, deleted: 0 } };
    }
    if (method === "DELETE") {
      state.copyAlive = false;
      return { ok: true };
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const deps: MakePrivateDeps = {
    get: async (url) => {
      const call = { method: "GET", url, body: undefined };
      calls.push(call);
      return respond(call);
    },
    send: async (method, url, body) => {
      const call = { method, url, body };
      calls.push(call);
      return respond(call);
    },
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    isUnlocked: () => state.unlocked,
    newWrappedDek: async () => "wrapped-sent",
    keysFor: async (ref, wrapped) => {
      expect([ref, wrapped]).toEqual([COPY, "wrapped-from-server"]);
      if (!state.unlocked) throw new Error("locked");
      return { seal: fakeSeal, open: fakeOpen };
    },
  };
  const run = newMakePrivateRun({ originalRef: ORIG, characterRef: CHAR, deleteImages: true });
  const finalizes = () => calls.filter((c) => c.method === "POST" && c.url === chatMakePrivateApi(ORIG));
  const deletes = () => calls.filter((c) => c.method === "DELETE");
  return { deps, run, calls, copy, state, finalizes, deletes };
}

// ── tests ──────────────────────────────────────────────────────────────────

describe("runMakePrivate — happy path", () => {
  it("copies everything sealed, verifies, then finalizes with deleteImages as given", async () => {
    const h = harness();
    const result = await runMakePrivate(h.deps, h.run);
    expect(result).toEqual({ ok: true, privateChatRef: COPY, images: { detached: 1, deleted: 0 } });

    // Order of calls: preflight → read → create → append → meta → verify → finalize.
    expect(h.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${chatMakePrivateApi(ORIG)}`,
      `GET ${chatSessionApi(ORIG)}`,
      `POST ${characterChatsApi(CHAR)}`,
      `POST ${privateChatMessagesApi(COPY)}`,
      `PATCH ${chatSessionApi(COPY)}`,
      `PATCH ${chatSessionApi(COPY)}`,
      `GET ${chatSessionApi(COPY)}`,
      `POST ${chatMakePrivateApi(ORIG)}`,
    ]);
    // The finalize carries the original's version as read: the server deletes
    // it only if nothing changed since.
    expect(h.finalizes()[0]?.body).toEqual({ privateChatRef: COPY, deleteImages: true, originalVersion: 3 });
    // The create pins the original's card, carries the fresh wrapped key, and
    // never reuses the user's empty draft (`fresh`).
    expect(h.calls[2]?.body).toEqual({ action: "new", private: true, wrappedDek: "wrapped-sent", cardId: "card-7", fresh: true });
  });

  it("carries the reply-length override", async () => {
    const h = harness({ replyTokensOverride: 300 });
    expect((await runMakePrivate(h.deps, h.run)).ok).toBe(true);
    expect(h.copy.replyTokens).toBe(300);
  });

  it("preserves order, roles, hidden flags, swipes and the active swipe; no seed opener", async () => {
    const h = harness();
    await runMakePrivate(h.deps, h.run);
    const opened = await Promise.all(
      h.copy.messages.map(async (m) => {
        const b: TextBinding = { chatRef: COPY, kind: "message", messageId: m.id ?? "" };
        return {
          role: m.role,
          content: await fakeOpen(b, m.content),
          ...(m.swipes ? { swipes: await Promise.all(m.swipes.map((s) => fakeOpen(b, s))), swipe_id: m.swipe_id } : {}),
          ...(m.hidden ? { hidden: true } : {}),
        };
      }),
    );
    expect(opened).toEqual(original());
    expect(new Set(h.copy.messages.map((m) => m.id)).size).toBe(4);
    expect(await fakeOpen({ chatRef: COPY, kind: "title" }, h.copy.title)).toBe("SECRET-title");
    expect(await fakeOpen({ chatRef: COPY, kind: "note" }, h.copy.authorsNote)).toBe("SECRET-note");
  });

  it("sends only envelopes to private routes and no plaintext anywhere", async () => {
    const h = harness();
    await runMakePrivate(h.deps, h.run);
    const urls = new Set(h.calls.map((c) => c.url));
    expect(urls).toEqual(
      new Set([chatMakePrivateApi(ORIG), chatSessionApi(ORIG), characterChatsApi(CHAR), privateChatMessagesApi(COPY), chatSessionApi(COPY)]),
    );
    for (const c of h.calls) {
      const json = JSON.stringify(c.body ?? null);
      for (const s of SECRETS) expect(json).not.toContain(s);
    }
    const appended = h.calls.find((c) => c.url === privateChatMessagesApi(COPY))?.body as {
      messages: { content: string; swipes?: string[] }[];
    };
    for (const m of appended.messages) {
      expect(isEnvelope(m.content)).toBe(true);
      for (const s of m.swipes ?? []) expect(isEnvelope(s)).toBe(true);
    }
    const meta = Object.assign({}, ...h.calls.filter((c) => c.method === "PATCH").map((c) => c.body)) as {
      title: string;
      authorsNote: string;
    };
    expect(isEnvelope(meta.title) && isEnvelope(meta.authorsNote)).toBe(true);
  });
});

describe("runMakePrivate — verification gates the finalize", () => {
  const cases: [string, (stored: WireMsg[]) => void][] = [
    ["one message missing", (s) => void s.pop()],
    ["an extra message", (s) => {
      const last = s.at(-1);
      if (last) s.push({ ...last });
    }],
    ["one message opens to different text", (s) => {
      const m = s[1];
      if (m?.id) m.content = ENVELOPE_PREFIX; // will not open
    }],
    ["one swipe missing", (s) => void s[0]?.swipes?.pop()],
    ["an extra swipe", (s) => {
      const first = s[0];
      if (first?.swipes?.[0]) first.swipes.push(first.swipes[0]);
    }],
    ["the active swipe moved", (s) => {
      const first = s[0];
      if (first) first.swipe_id = 0;
    }],
    ["a hidden flag dropped", (s) => {
      const m = s[2];
      if (m) delete m.hidden;
    }],
  ];
  for (const [name, tamper] of cases) {
    it(`${name} → stops at verifying, original kept, nothing deleted`, async () => {
      const h = harness({ tamper });
      const result = await runMakePrivate(h.deps, h.run);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure).toMatchObject({ step: "verifying", code: "verify_failed", originalKept: true });
      expect(h.finalizes()).toHaveLength(0);
      expect(h.deletes()).toHaveLength(0);
    });
  }

  it("a message re-sealed to other text fails verification", async () => {
    const h = harness({
      tamper: (s) => {
        const m = s[3];
        if (m?.id) m.content = fakeSealSync({ chatRef: COPY, kind: "message", messageId: m.id }, "SOMETHING ELSE");
      },
    });
    const result = await runMakePrivate(h.deps, h.run);
    expect(result.ok ? null : result.failure.step).toBe("verifying");
    expect(h.finalizes()).toHaveLength(0);
  });
});

/** Synchronous twin of fakeSeal (tamper hooks are sync). */
function fakeSealSync(binding: TextBinding, text: string): string {
  const body = new TextEncoder().encode(JSON.stringify({ binding, text }));
  const bytes = new Uint8Array(ENVELOPE_MIN_BYTES + body.length);
  bytes[0] = ENVELOPE_VERSION;
  bytes.set(body, ENVELOPE_MIN_BYTES);
  return ENVELOPE_PREFIX + bytesToBase64(bytes);
}

describe("runMakePrivate — batches", () => {
  it("uploads ≤ 500 per call, in order, and reports progress", async () => {
    const many: WireMsg[] = Array.from({ length: 1203 }, (_, i) => ({ role: i % 2 ? "character" : "user", content: `m${i}` }));
    const h = harness({ messages: many });
    const progress: number[] = [];
    const result = await runMakePrivate({ ...h.deps, onProgress: (p) => progress.push(p.done) }, h.run);
    expect(result.ok).toBe(true);
    const sizes = h.calls
      .filter((c) => c.url === privateChatMessagesApi(COPY))
      .map((c) => (c.body as { messages: unknown[] }).messages.length);
    expect(sizes).toEqual([500, 500, 203]);
    expect(progress).toEqual([0, 500, 1000, 1203]);
    const texts = await Promise.all(
      h.copy.messages.map((m) => fakeOpen({ chatRef: COPY, kind: "message", messageId: m.id ?? "" }, m.content)),
    );
    expect(texts).toEqual(many.map((m) => m.content));
  });

  it("splits a batch under the body ceiling", () => {
    const big = "x".repeat(1_000_000);
    const msgs = Array.from({ length: 10 }, (_, i) => ({ id: `id${i}`, role: "user" as const, content: big }));
    const first = nextBatchEnd(msgs, 0);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(10);
  });
});

describe("runMakePrivate — failure and retry", () => {
  it("a failed batch → retry resumes without a second chat or duplicates", async () => {
    const many: WireMsg[] = Array.from({ length: 700 }, (_, i) => ({ role: "user", content: `m${i}` }));
    let failNext = true;
    const h = harness({
      messages: many,
      fail: (c) => {
        const second = c.url === privateChatMessagesApi(COPY) && (c.body as { messages: unknown[] }).messages.length === 200;
        if (second && failNext) {
          failNext = false;
          return new ApiError(500, "down");
        }
        return null;
      },
    });
    const first = await runMakePrivate(h.deps, h.run);
    expect(first.ok ? null : first.failure).toMatchObject({ step: "saving", originalKept: true });
    expect(h.deletes()).toHaveLength(0);
    expect(h.finalizes()).toHaveLength(0);

    const second = await runMakePrivate(h.deps, h.run);
    expect(second.ok).toBe(true);
    expect(h.copy.created).toBe(1);
    expect(h.copy.messages).toHaveLength(700);
    // The second retry call was only the failed batch, not the first again.
    const appends = h.calls.filter((c) => c.url === privateChatMessagesApi(COPY)).map((c) => (c.body as { messages: unknown[] }).messages.length);
    expect(appends).toEqual([500, 200, 200]);
  });

  it("a batch that landed but whose response was lost (409 message_id_conflict) counts as stored", async () => {
    const h = harness();
    let lose = true;
    const send: MakePrivateDeps["send"] = async (method, url, body) => {
      const res = await h.deps.send(method, url, body);
      if (url === privateChatMessagesApi(COPY) && lose) {
        lose = false;
        throw new ApiError(502, "gateway");
      }
      return res;
    };
    const first = await runMakePrivate({ ...h.deps, send }, h.run);
    expect(first.ok ? null : first.failure.step).toBe("saving");
    const second = await runMakePrivate({ ...h.deps, send }, h.run);
    expect(second.ok).toBe(true);
    expect(h.copy.messages).toHaveLength(4);
  });

  it("a failed finalize → retry re-sends only the finalize", async () => {
    let failOnce = true;
    const h = harness({
      fail: (c) => {
        if (c.method === "POST" && c.url === chatMakePrivateApi(ORIG) && failOnce) {
          failOnce = false;
          return new ApiError(500, "boom");
        }
        return null;
      },
    });
    const first = await runMakePrivate(h.deps, h.run);
    // A 5xx: the server may have deleted it — never claimed "unchanged".
    expect(first.ok ? null : first.failure).toMatchObject({ step: "removing", originalKept: "unknown" });
    expect(h.deletes()).toHaveLength(0);
    const before = h.calls.length;
    const second = await runMakePrivate(h.deps, h.run);
    expect(second.ok).toBe(true);
    expect(h.calls.slice(before).map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${chatMakePrivateApi(ORIG)}`]);
  });

  it("a background version bump (nothing copied changed) → re-reads, re-verifies and finalizes on the new version", async () => {
    let first = true;
    const h = harness({
      fail: (c) => {
        if (c.method !== "POST" || c.url !== chatMakePrivateApi(ORIG) || !first) return null;
        first = false;
        h.state.version = 4; // a summary job landed: same messages, new version
        return new ApiError(409, "x", "copy_mismatch");
      },
    });
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok).toBe(true);
    expect(h.finalizes().map((c) => (c.body as { originalVersion: number }).originalVersion)).toEqual([3, 4]);
  });

  it("a REAL change behind the version bump → still copy_mismatch, one finalize, nothing deleted", async () => {
    const messages = original();
    let first = true;
    const h = harness({
      messages,
      fail: (c) => {
        if (c.method !== "POST" || c.url !== chatMakePrivateApi(ORIG) || !first) return null;
        first = false;
        h.state.version = 4;
        const last = messages.at(-1);
        if (last) last.content = "SECRET-edited-in-another-tab";
        return new ApiError(409, "x", "copy_mismatch");
      },
    });
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ step: "removing", code: "copy_mismatch", originalKept: true });
    expect(h.finalizes()).toHaveLength(1);
    expect(h.state.originalAlive).toBe(true);
  });

  it("copy_mismatch and lapsed pass map to their codes, nothing deleted", async () => {
    const h = harness({
      fail: (c) => (c.method === "POST" && c.url === chatMakePrivateApi(ORIG) ? new ApiError(409, "x", "copy_mismatch") : null),
    });
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ step: "removing", code: "copy_mismatch", originalKept: true });
    expect(h.deletes()).toHaveLength(0);

    const g = harness({
      fail: (c) => (c.method === "POST" && c.url === chatMakePrivateApi(ORIG) ? new ApiError(409, "Server says no.", "conflict") : null),
    });
    const gr = await runMakePrivate(g.deps, g.run);
    expect(gr.ok ? null : gr.failure).toMatchObject({ code: "conflict", message: "Server says no." });
  });

  it("ineligible preflight stops at checking before anything is created", async () => {
    const h = harness({ eligible: false });
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ step: "checking", code: "private_pass_lapsed", originalKept: true });
    expect(h.copy.created).toBe(0);
  });

  it("locked at start → checking/locked; nothing sent", async () => {
    const h = harness();
    h.state.unlocked = false;
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ step: "checking", code: "locked", originalKept: true });
    expect(h.calls).toHaveLength(0);
  });

  it("a lock mid-run stops it as locked, original kept, nothing deleted", async () => {
    const h = harness();
    // The session locks once the copy holds messages (between saving and verifying).
    const keysFor: MakePrivateDeps["keysFor"] = async (ref, w) => {
      if (h.copy.messages.length > 0) h.state.unlocked = false;
      return h.deps.keysFor(ref, w);
    };
    const r = await runMakePrivate({ ...h.deps, keysFor }, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ code: "locked", originalKept: true });
    expect(h.finalizes()).toHaveLength(0);
    expect(h.deletes()).toHaveLength(0);
  });

  it("deleteImages: false is passed through as false", async () => {
    const h = harness();
    const run = newMakePrivateRun({ originalRef: ORIG, characterRef: CHAR, deleteImages: false });
    expect((await runMakePrivate(h.deps, run)).ok).toBe(true);
    expect(h.finalizes()[0]?.body).toEqual({ privateChatRef: COPY, deleteImages: false, originalVersion: 3 });
  });

  it("a finalize that landed but whose answer was lost: the resend 404s, the copy is there → done", async () => {
    const h = harness();
    let lose = true;
    const send: MakePrivateDeps["send"] = async (method, url, body) => {
      const res = await h.deps.send(method, url, body);
      if (url === chatMakePrivateApi(ORIG) && lose) {
        lose = false;
        throw new NetworkError(new TypeError("reset"));
      }
      return res;
    };
    const first = await runMakePrivate({ ...h.deps, send }, h.run);
    expect(first.ok ? null : first.failure).toMatchObject({ step: "removing", code: "network", originalKept: "unknown" });
    const second = await runMakePrivate({ ...h.deps, send }, h.run);
    expect(second).toEqual({ ok: true, privateChatRef: COPY, images: null });
  });

  it("a 404 finalize with the copy gone too stays a failure, original unknown", async () => {
    let failOnce = true;
    const h = harness({
      fail: (c) => (c.url === chatMakePrivateApi(ORIG) && c.method === "POST" && failOnce ? ((failOnce = false), new ApiError(500, "x")) : null),
    });
    await runMakePrivate(h.deps, h.run);
    h.state.originalAlive = false;
    h.state.copyAlive = false;
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ step: "removing", originalKept: "unknown" });
    expect(await discardCopy(h.deps, h.run)).toBe(false);
  });
});

describe("discardCopy (explicit cancel)", () => {
  it("deletes the COPY only, never the original", async () => {
    const h = harness({ fail: (c) => (c.method === "PATCH" ? new ApiError(500, "down") : null) });
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok).toBe(false);
    expect(h.deletes()).toHaveLength(0);
    expect(await discardCopy(h.deps, h.run)).toBe(true);
    expect(h.deletes().map((c) => c.url)).toEqual([chatSessionApi(COPY)]);
  });

  it("keeps the copy when a sent finalize may have removed the original", async () => {
    const h = harness();
    const send: MakePrivateDeps["send"] = async (method, url, body) => {
      const res = await h.deps.send(method, url, body);
      if (url === chatMakePrivateApi(ORIG)) throw new ApiError(502, "lost response");
      return res;
    };
    const r = await runMakePrivate({ ...h.deps, send }, h.run);
    expect(r.ok).toBe(false);
    expect(await discardCopy(h.deps, h.run)).toBe(false);
    expect(h.deletes()).toHaveLength(0);
  });

  it("keeps the copy after a finalize whose outcome is unknown — even while the original still reads back", async () => {
    // The request never landed here, but the client cannot know that: the
    // server may still be committing it, so a fresh read proves nothing.
    const h = harness({
      fail: (c) => (c.method === "POST" && c.url === chatMakePrivateApi(ORIG) ? new NetworkError(new TypeError("timeout")) : null),
    });
    const r = await runMakePrivate(h.deps, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ step: "removing", originalKept: "unknown" });
    expect(h.state.originalAlive).toBe(true);
    expect(await discardCopy(h.deps, h.run)).toBe(false);
    expect(h.deletes()).toHaveLength(0);
  });

  it("an aborted finalize is unknown too: Cancel keeps the copy", async () => {
    const ctrl = new AbortController();
    const h = harness({
      fail: (c) => {
        if (c.method === "POST" && c.url === chatMakePrivateApi(ORIG)) {
          ctrl.abort();
          return new DOMException("aborted", "AbortError");
        }
        return null;
      },
    });
    const r = await runMakePrivate({ ...h.deps, signal: ctrl.signal }, h.run);
    expect(r.ok ? null : r.failure).toMatchObject({ code: "aborted", originalKept: "unknown" });
    expect(await discardCopy(h.deps, h.run)).toBe(false);
  });

  it("a definitive refusal (409 copy_mismatch) → Cancel deletes the copy once the original reads back", async () => {
    const h = harness({
      fail: (c) => (c.method === "POST" && c.url === chatMakePrivateApi(ORIG) ? new ApiError(409, "x", "copy_mismatch") : null),
    });
    await runMakePrivate(h.deps, h.run);
    expect(await discardCopy(h.deps, h.run)).toBe(true);
    expect(h.deletes().map((c) => c.url)).toEqual([chatSessionApi(COPY)]);
  });

  it("an unknown finalize, THEN a definitive refusal on the retry → Cancel still keeps the copy (the first may be committing)", async () => {
    let n = 0;
    const h = harness({
      fail: (c) => {
        if (c.method !== "POST" || c.url !== chatMakePrivateApi(ORIG)) return null;
        return ++n === 1 ? new NetworkError(new TypeError("timeout")) : new ApiError(409, "x", "copy_mismatch");
      },
    });
    await runMakePrivate(h.deps, h.run); // unknown
    const second = await runMakePrivate(h.deps, h.run); // refused
    expect(second.ok ? null : second.failure).toMatchObject({ step: "removing", code: "copy_mismatch" });
    expect(await discardCopy(h.deps, h.run)).toBe(false);
    expect(h.deletes()).toHaveLength(0);
  });

  it("before any finalize, a copy is kept when the original does not read back", async () => {
    const h = harness({ fail: (c) => (c.method === "PATCH" ? new ApiError(500, "down") : null) });
    await runMakePrivate(h.deps, h.run);
    h.state.originalAlive = false;
    expect(await discardCopy(h.deps, h.run)).toBe(false);
    expect(h.deletes()).toHaveLength(0);
  });

  it("does nothing before a copy exists", async () => {
    const h = harness({ eligible: false });
    await runMakePrivate(h.deps, h.run);
    expect(await discardCopy(h.deps, h.run)).toBe(false);
    expect(h.deletes()).toHaveLength(0);
  });
});
