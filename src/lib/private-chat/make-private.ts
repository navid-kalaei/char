// "Make private" — the browser's sequencing, as pure functions
// (docs/roadmap/engineering/private-encrypted-chats.md §11.3, §11.9 #1).
//
// A normal chat becomes private by COPY: the browser reads the original's
// plaintext, creates a new private chat under a fresh key, seals and uploads
// every message, re-reads the copy and proves every message opens to exactly
// the original text — and only then asks the server to remove the original.
// No WebCrypto, no fetch and no key-session here (the crypto guard's R2: this
// module is not "use client"); `use-make-private.ts` injects the real ones.
//
//   checking   → unlocked? preflight says eligible?
//   encrypting → read the original (plaintext) → create the private chat
//                (no seed opener: the copy carries the original's own first
//                message) — remembered, so a retry never makes a second one
//   saving     → seal + append in order, ≤ 500 per call (and under the body
//                ceiling); then the title and author's note, sealed
//   verifying  → re-read the copy; same count, ids, roles, hidden flags, every
//                text and swipe opens to the original's — no sampling
//   removing   → POST make-private on the ORIGINAL (unpublish + hard delete)
//   done
//
// Failure semantics: nothing before the finalize POST touches the original,
// and a finalize the server REFUSED (4xx) changed nothing either — those are
// `originalKept: true`. A finalize whose outcome is unknown (network, abort,
// 5xx: it may have landed) is `originalKept: "unknown"`. A failure never
// deletes anything — the half-made copy is deleted only by an explicit
// `discardCopy` (cancel), and never while the original may be gone.
// Calling `runMakePrivate(deps, run)` again resumes where `run` stopped; a
// re-sent finalize that 404s while the copy is there means it landed: done.
//
// Plaintext: the original's text is held in `run.source` (the caller's ref)
// from `encrypting` until the run is dropped; it is sent nowhere — every
// request to a private route carries envelopes only.

import { z } from "zod";
import {
  COPY_MISMATCH_CODE,
  MAX_PRIVATE_APPEND_MESSAGES,
  MAX_PRIVATE_TRANSCRIPT_CHARS,
  MAX_PRIVATE_TRANSCRIPT_MESSAGES,
  MakePrivatePreflightSchema,
  MakePrivateResultSchema,
  sealedChars,
  type MakePrivateBody,
} from "@/lib/chat/private-chat";
import { PRIVATE_PASS_LAPSED_CODE } from "@/lib/privacy/pass-schema";
import { chatMakePrivateApi, chatSessionApi, privateChatMessagesApi } from "@/lib/api-urls";
import { MAX_REQUEST_BODY_BYTES } from "@/lib/chat-import/limits";
import { STORED_ROLES } from "@/lib/inference/message-roles";
import { ApiError, NetworkError } from "@/lib/api-client";
import {
  createPrivateChat,
  PrivateChatCreatedSchema,
  sealMessage,
  type Open,
  type PlainStoredMessage,
  type Seal,
  type Send,
} from "@/lib/private-chat/private-turn";

// ── wire ───────────────────────────────────────────────────────────────────

export type MakePrivateStep = "idle" | "checking" | "encrypting" | "saving" | "verifying" | "removing" | "done";
export type MakePrivateRunningStep = Exclude<MakePrivateStep, "idle" | "done">;
export interface MakePrivateFailure {
  step: MakePrivateRunningStep;
  message: string;
  code?: string;
  /** true = the original is certainly whole · "unknown" = a finalize was sent
   *  and may have removed it (Retry finishes; Cancel keeps the copy). */
  originalKept: true | "unknown";
}

export { MakePrivatePreflightSchema, type MakePrivatePreflight } from "@/lib/chat/private-chat";

/** One stored message as `GET chatSessionApi(ref)` returns it (ChatWire). On a
 *  normal chat the text is plaintext; on a private one, envelopes and an id. */
const WireMessageSchema = z.object({
  id: z.string().optional(),
  role: z.enum(STORED_ROLES),
  content: z.string(),
  swipes: z.array(z.string()).optional(),
  swipe_id: z.number().int().nonnegative().optional(),
  hidden: z.boolean().optional(),
  at: z.number().optional(),
});
const WireChatSchema = z.object({
  chat: z.object({
    title: z.string(),
    /** Bumped by every write to the chat — the finalize's change token. */
    version: z.number().int().nonnegative(),
    authorsNote: z.string().optional(),
    replyTokensOverride: z.number().int().nonnegative().nullable().optional(),
    /** The pinned card snapshot — the copy composes against the same one. */
    characterId: z.string().optional(),
    private: z.boolean().optional(),
    messages: z.array(WireMessageSchema),
  }),
});
type WireMessage = z.infer<typeof WireMessageSchema>;

// ── injected dependencies ──────────────────────────────────────────────────

export interface MakePrivateDeps {
  /** GET JSON; rejects (ApiError) on non-2xx. */
  get(url: string): Promise<unknown>;
  /** A JSON request; rejects (ApiError) on non-2xx. */
  send(method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<unknown>;
  newId(): string;
  /** Is the key session unlocked right now? Checked before every step and
   *  after every failure (a lock mid-run is reported as a lock). */
  isUnlocked(): boolean;
  /** A fresh chat key, wrapped by the master key. Rejects when locked. */
  newWrappedDek(): Promise<string>;
  /** Seal/open for a chat, from ITS wrapped key. Rejects when locked. */
  keysFor(chatRef: string, wrappedDek: string): Promise<{ seal: Seal; open: Open }>;
  onStep?(step: MakePrivateRunningStep): void;
  /** Messages confirmed stored in the copy, of `total`. */
  onProgress?(progress: { done: number; total: number }): void;
  signal?: AbortSignal;
}

// ── the run (resumable state) ──────────────────────────────────────────────

export interface MakePrivateSource {
  title: string;
  note: string;
  /** The original's `version` when read: the finalize deletes it only if
   *  unchanged since. */
  version: number;
  replyTokensOverride: number | null;
  cardId?: string;
  /** Normalized (see `normalizeMessage`), each under a freshly minted id. */
  messages: (PlainStoredMessage & { at?: number })[];
}

export interface MakePrivateRun {
  readonly originalRef: string;
  readonly characterRef: string;
  readonly deleteImages: boolean;
  checked: boolean;
  source: MakePrivateSource | null;
  copy: { chatRef: string; wrappedDek: string } | null;
  /** Messages of `source` confirmed stored, in order. */
  stored: number;
  metaStored: boolean;
  verified: boolean;
  /** A finalize POST was sent and its outcome is unknown (it may have landed):
   *  set before each send, cleared by an answer from the server that it did
   *  not (a 4xx). While set, `discardCopy` never deletes the copy. */
  finalizeUnknown: boolean;
  /** Some finalize EVER ended with an unknown outcome (network / 5xx / abort).
   *  Never cleared: that request may still be committing on the server after a
   *  later retry was refused, so Cancel must not delete the copy in this run. */
  finalizeEverUnknown: boolean;
  done: boolean;
}

export function newMakePrivateRun(args: { originalRef: string; characterRef: string; deleteImages: boolean }): MakePrivateRun {
  return {
    ...args,
    checked: false,
    source: null,
    copy: null,
    stored: 0,
    metaStored: false,
    verified: false,
    finalizeUnknown: false,
    finalizeEverUnknown: false,
    done: false,
  };
}

export type MakePrivateResult =
  | { ok: true; privateChatRef: string; images: { detached: number; deleted: number } | null }
  | { ok: false; failure: MakePrivateFailure };

// ── message shape ──────────────────────────────────────────────────────────

/** The form a message is stored in a private chat: swipes only on a character
 *  message with ≥ 2 of them and an in-range `swipeId`, and then `content` IS
 *  the active swipe (`sealMessage` + the store's schema). What verification
 *  compares against, so it is the exact shape that was sealed. */
export function normalizeMessage(m: {
  role: PlainStoredMessage["role"];
  content: string;
  hidden?: boolean;
  swipes?: readonly string[];
  swipeId?: number;
}): Omit<PlainStoredMessage, "id"> {
  const hidden = m.hidden ? { hidden: true } : {};
  const swipeId = m.swipeId ?? 0;
  const active = m.swipes?.[swipeId];
  if (m.role === "character" && m.swipes && m.swipes.length >= 2 && active !== undefined) {
    return { role: m.role, content: active, swipes: [...m.swipes], swipeId, ...hidden };
  }
  return { role: m.role, content: m.content, ...hidden };
}

/** JSON bytes one append may carry: the platform ceiling with headroom for the
 *  keys and ids around the envelopes (sealedChars is already worst case). */
const APPEND_BODY_BUDGET = Math.floor(MAX_REQUEST_BODY_BYTES * 0.8);
const PER_MESSAGE_OVERHEAD = 256;

function sealedSize(m: PlainStoredMessage): number {
  const swipes = m.swipes ?? [];
  return PER_MESSAGE_OVERHEAD + sealedChars(m.content.length) + swipes.reduce((n, s) => n + sealedChars(s.length), 0);
}

/** The next batch from `start`: ≤ 500 messages and under the body budget (a
 *  single message always goes, alone). Deterministic, so a retry re-sends
 *  exactly the batch that failed — same ids — and a 409 means it landed. */
export function nextBatchEnd(messages: readonly PlainStoredMessage[], start: number): number {
  let bytes = 0;
  let end = start;
  while (end < messages.length && end - start < MAX_PRIVATE_APPEND_MESSAGES) {
    const m = messages[end];
    if (!m) break;
    const size = sealedSize(m);
    if (end > start && bytes + size > APPEND_BODY_BUDGET) break;
    bytes += size;
    end++;
  }
  return end;
}

// ── failures ───────────────────────────────────────────────────────────────

class StepError extends Error {
  // A plain field, not a parameter property: the booted suite loads this module
  // through Node's strip-only TS loader, which rejects parameter properties.
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "StepError";
    this.code = code;
  }
}

const LOCKED_MESSAGE = "Private chats locked, so the copy stopped. Unlock and try again — your original chat is untouched.";
const TOO_LONG_MESSAGE = `This chat is too long to make private: a private chat over ${MAX_PRIVATE_TRANSCRIPT_MESSAGES.toLocaleString("en-US")} messages (or about ${MAX_PRIVATE_TRANSCRIPT_CHARS.toLocaleString("en-US")} characters) could never be copied back out or published.`;
const FINALIZE_UNKNOWN =
  "Your private copy is saved, but we couldn’t confirm whether the original was removed. Retry to finish.";
const STEP_FAILED: Record<MakePrivateRunningStep, string> = {
  checking: "Couldn’t check whether this chat can be made private.",
  encrypting: "Couldn’t read and encrypt this chat.",
  saving: "Couldn’t save the private copy.",
  verifying: "Couldn’t confirm the private copy, so nothing was deleted.",
  removing: "The private copy is saved, but the original couldn’t be removed yet.",
};

function describe(step: MakePrivateRunningStep, err: unknown): { message: string; code?: string } {
  if (err instanceof StepError) return { message: err.message, code: err.code };
  if (err instanceof ApiError) {
    if (err.code === PRIVATE_PASS_LAPSED_CODE) {
      return { message: "Your Private pass isn’t active, so this chat can’t be made private. Your original chat is untouched.", code: err.code };
    }
    if (err.code === COPY_MISMATCH_CODE) {
      return {
        message: "The original chat changed while it was being copied, so it was kept. Discard this copy, then make the chat private again.",
        code: err.code,
      };
    }
    // Generic conflict (`legalHoldResponse`): the server's words; never guess.
    if (err.code === "conflict") return { message: err.message, code: err.code };
    return { message: `${STEP_FAILED[step]} ${err.message}`, ...(err.code ? { code: err.code } : {}) };
  }
  if (err instanceof NetworkError) return { message: `${STEP_FAILED[step]} ${err.message}`, code: "network" };
  return { message: STEP_FAILED[step] };
}

function alreadyStored(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === "message_id_conflict";
}

// ── the run ────────────────────────────────────────────────────────────────

/**
 * Run (or resume) a make-private. Every step skips what `run` says is already
 * done. Never throws: a failure is returned with the step it stopped at.
 */
export async function runMakePrivate(deps: MakePrivateDeps, run: MakePrivateRun): Promise<MakePrivateResult> {
  const at: { step: MakePrivateRunningStep } = { step: "checking" };
  const enter = (next: MakePrivateRunningStep) => {
    at.step = next;
    deps.signal?.throwIfAborted();
    if (!deps.isUnlocked()) throw new StepError(LOCKED_MESSAGE, "locked");
    deps.onStep?.(next);
  };
  try {
    if (!run.checked) {
      enter("checking");
      await check(deps, run);
      run.checked = true;
    }
    if (!run.source || !run.copy) {
      enter("encrypting");
      run.source ??= await readOriginal(deps, run.originalRef);
      run.copy ??= await createCopy(deps, run.characterRef, run.source.cardId);
    }
    if (run.stored < run.source.messages.length || !run.metaStored) {
      enter("saving");
      await save(deps, run, run.source, run.copy);
    }
    if (!run.verified) {
      enter("verifying");
      await verify(deps, run.source, run.copy);
      run.verified = true;
    }
    enter("removing");
    let raw: unknown;
    for (let recheck = 0; ; recheck++) {
      const body: MakePrivateBody = {
        privateChatRef: run.copy.chatRef,
        deleteImages: run.deleteImages,
        originalVersion: run.source.version,
      };
      try {
        run.finalizeUnknown = true;
        raw = await deps.send("POST", chatMakePrivateApi(run.originalRef), body);
        break;
      } catch (err) {
        if (!(err instanceof ApiError) || err.status < 400 || err.status >= 500) {
          run.finalizeEverUnknown = true;
          throw err; // unknown: finalizeUnknown stays set
        }
        if (err.status !== 404) {
          run.finalizeUnknown = false; // a refusal: the transaction deleted nothing
          // A summary or memory job finishing on the original bumps its version
          // without touching anything that is copied. Read it again; if the copy
          // still equals it, finalize against the version just read.
          if (err.code === COPY_MISMATCH_CODE && recheck < MAX_VERSION_RECHECKS && (await copyStillMatches(deps, run))) continue;
          throw err;
        }
        // The original is not there. If the copy is, an earlier finalize landed
        // and only its answer was lost — the run is done. Otherwise unknown.
        if (!(await copyIsThere(deps, run.copy.chatRef))) throw err;
        break;
      }
    }
    run.done = true;
    run.finalizeUnknown = false;
    // Read leniently: a 2xx means the original is gone, whatever the body says.
    const parsed = MakePrivateResultSchema.safeParse(raw);
    return { ok: true, privateChatRef: run.copy.chatRef, images: parsed.success ? parsed.data.images : null };
  } catch (err) {
    const originalKept = run.finalizeUnknown ? ("unknown" as const) : true;
    if (deps.signal?.aborted) {
      return { ok: false, failure: { step: at.step, message: "Stopped.", code: "aborted", originalKept } };
    }
    if (originalKept === "unknown") {
      const { code } = describe(at.step, err);
      return { ok: false, failure: { step: at.step, message: FINALIZE_UNKNOWN, ...(code ? { code } : {}), originalKept } };
    }
    // A lock that landed mid-step surfaces as whatever the key call threw.
    const why = deps.isUnlocked() ? describe(at.step, err) : { message: LOCKED_MESSAGE, code: "locked" };
    return { ok: false, failure: { step: at.step, ...why, originalKept } };
  }
}

/** Background jobs on one chat are few (summary, memory extraction, title). */
const MAX_VERSION_RECHECKS = 3;

/**
 * After a `copy_mismatch`: did the original only change in ways the copy does
 * not carry? True (and `run.source` moves to the fresh read) when the original
 * has a NEW version and the stored copy still opens to exactly what it holds
 * now. False for every real mismatch — an edit, a new message, a wrong copy.
 */
async function copyStillMatches(deps: MakePrivateDeps, run: MakePrivateRun): Promise<boolean> {
  if (!run.source || !run.copy) return false;
  try {
    const fresh = await readOriginal(deps, run.originalRef);
    if (fresh.version === run.source.version || fresh.messages.length !== run.source.messages.length) return false;
    // The copy's message ids were minted at the first read; a fresh read mints
    // new ones, so compare by position under the ids the copy was sealed with.
    const ids = run.source.messages.map((m) => m.id);
    const rebased = { ...fresh, messages: fresh.messages.map((m, i) => ({ ...m, id: ids[i] ?? m.id })) };
    await verify(deps, rebased, run.copy);
    run.source = rebased;
    return true;
  } catch {
    return false;
  }
}

/** Is the private copy readable (a live private chat of this user)? */
async function copyIsThere(deps: Pick<MakePrivateDeps, "get">, chatRef: string): Promise<boolean> {
  try {
    const parsed = WireChatSchema.safeParse(await deps.get(chatSessionApi(chatRef)));
    return parsed.success && parsed.data.chat.private === true;
  } catch {
    return false;
  }
}

async function check(deps: MakePrivateDeps, run: MakePrivateRun) {
  const parsed = MakePrivatePreflightSchema.safeParse(await deps.get(chatMakePrivateApi(run.originalRef)));
  if (!parsed.success) throw new StepError(STEP_FAILED.checking, "bad_response");
  if (!parsed.data.eligible) {
    const reason = parsed.data.reason ?? "unavailable";
    throw new StepError(
      reason === PRIVATE_PASS_LAPSED_CODE
        ? "Your Private pass isn’t active, so this chat can’t be made private."
        : reason === "already_private"
          ? "This chat is already private."
          : reason === "too_long"
            ? TOO_LONG_MESSAGE
            : "This chat can’t be made private right now.",
      reason,
    );
  }
}

async function readOriginal(deps: MakePrivateDeps, ref: string): Promise<MakePrivateSource> {
  const parsed = WireChatSchema.safeParse(await deps.get(chatSessionApi(ref)));
  if (!parsed.success) throw new StepError(STEP_FAILED.encrypting, "bad_response");
  const { chat } = parsed.data;
  if (chat.private) throw new StepError("This chat is already private.", "already_private");
  return {
    title: chat.title,
    note: chat.authorsNote ?? "",
    version: chat.version,
    replyTokensOverride: chat.replyTokensOverride ?? null,
    ...(chat.characterId ? { cardId: chat.characterId } : {}),
    messages: chat.messages.map((m) => ({
      id: deps.newId(),
      ...normalizeMessage({ ...m, ...(m.swipe_id !== undefined ? { swipeId: m.swipe_id } : {}) }),
      ...(m.at !== undefined && Number.isInteger(m.at) && m.at >= 0 ? { at: m.at } : {}),
    })),
  };
}

/** Create the private chat through the ONE create path (`createPrivateChat`),
 *  minus the seed opener: the response's `seed` is dropped before it sees it.
 *  The response's own `wrappedDek` is the one kept (a reused draft has its). */
async function createCopy(deps: MakePrivateDeps, characterRef: string, cardId: string | undefined) {
  const got: { wrappedDek: string | null } = { wrappedDek: null };
  const send: Send = async (method, url, body) => {
    // `fresh`: never the user's empty draft — it holds its own sealed opener.
    const fresh = typeof body === "object" && body !== null ? { ...body, fresh: true } : body;
    const parsed = PrivateChatCreatedSchema.safeParse(await deps.send(method, url, fresh));
    if (!parsed.success) return null; // createPrivateChat refuses it
    got.wrappedDek = parsed.data.chat.wrappedDek;
    return { chat: parsed.data.chat };
  };
  const { chatRef } = await createPrivateChat(
    {
      send,
      newId: () => deps.newId(),
      newWrappedDek: () => deps.newWrappedDek(),
      sealerFor: () => Promise.reject(new Error("no opener is stored on a copy")),
    },
    { characterRef, ...(cardId ? { cardId } : {}) },
  );
  if (!got.wrappedDek) throw new StepError(STEP_FAILED.encrypting, "bad_response");
  return { chatRef, wrappedDek: got.wrappedDek };
}

async function save(
  deps: MakePrivateDeps,
  run: MakePrivateRun,
  source: MakePrivateSource,
  copy: { chatRef: string; wrappedDek: string },
) {
  const { seal } = await deps.keysFor(copy.chatRef, copy.wrappedDek);
  const total = source.messages.length;
  deps.onProgress?.({ done: run.stored, total });
  while (run.stored < total) {
    deps.signal?.throwIfAborted();
    const end = nextBatchEnd(source.messages, run.stored);
    const batch = source.messages.slice(run.stored, end);
    const sealed = await Promise.all(
      batch.map(async (m) => ({
        ...(await sealMessage(seal, copy.chatRef, m)),
        ...(m.at !== undefined ? { at: m.at } : {}),
      })),
    );
    try {
      await deps.send("POST", privateChatMessagesApi(copy.chatRef), { messages: sealed });
    } catch (err) {
      // An earlier attempt landed and only its response was lost.
      if (!alreadyStored(err)) throw err;
    }
    run.stored = end;
    deps.onProgress?.({ done: end, total });
  }
  if (!run.metaStored) {
    // One field per PATCH: the route applies the first it finds and returns.
    // Each is a set, so a retry re-sending all of them is harmless.
    const url = chatSessionApi(copy.chatRef);
    if (source.title) await deps.send("PATCH", url, { title: await seal({ chatRef: copy.chatRef, kind: "title" }, source.title) });
    if (source.note) await deps.send("PATCH", url, { authorsNote: await seal({ chatRef: copy.chatRef, kind: "note" }, source.note) });
    if (source.replyTokensOverride !== null) await deps.send("PATCH", url, { replyTokens: source.replyTokensOverride });
    run.metaStored = true;
  }
}

/** Re-read the copy and prove it: every message, every swipe, the title and
 *  the note open with the new key to exactly what was sealed. */
async function verify(deps: MakePrivateDeps, source: MakePrivateSource, copy: { chatRef: string; wrappedDek: string }) {
  const parsed = WireChatSchema.safeParse(await deps.get(chatSessionApi(copy.chatRef)));
  if (!parsed.success) throw new StepError(STEP_FAILED.verifying, "bad_response");
  const stored = parsed.data.chat;
  const mismatch = (detail: string) =>
    new StepError(`The private copy didn’t match the original (${detail}), so nothing was deleted.`, "verify_failed");
  if (stored.messages.length !== source.messages.length) {
    throw mismatch(`${stored.messages.length} of ${source.messages.length} messages`);
  }
  const { open } = await deps.keysFor(copy.chatRef, copy.wrappedDek);
  const opens = async (binding: Parameters<Open>[0], envelope: string, expected: string) => {
    try {
      return (await open(binding, envelope)) === expected;
    } catch {
      return false;
    }
  };
  const results = await Promise.all(
    source.messages.map((want, i) => verifyMessage(stored.messages[i], want, copy.chatRef, opens)),
  );
  const bad = results.findIndex((ok) => !ok);
  if (bad >= 0) throw mismatch(`message ${bad + 1}`);
  if (!(await opens({ chatRef: copy.chatRef, kind: "title" }, stored.title, source.title)) && (source.title || stored.title)) {
    throw mismatch("the title");
  }
  const note = stored.authorsNote ?? "";
  if (!(await opens({ chatRef: copy.chatRef, kind: "note" }, note, source.note)) && (source.note || note)) {
    throw mismatch("the author’s note");
  }
}

async function verifyMessage(
  got: WireMessage | undefined,
  want: PlainStoredMessage,
  chatRef: string,
  opens: (binding: Parameters<Open>[0], envelope: string, expected: string) => Promise<boolean>,
): Promise<boolean> {
  if (!got || got.id !== want.id || got.role !== want.role || (got.hidden ?? false) !== (want.hidden ?? false)) return false;
  const binding = { chatRef, kind: "message" as const, messageId: want.id };
  if (!(await opens(binding, got.content, want.content))) return false;
  const wantSwipes = want.swipes ?? [];
  const gotSwipes = got.swipes ?? [];
  if (wantSwipes.length === 0) {
    // A plain message: the store may echo its content as a lone swipe.
    if (gotSwipes.length > 1) return false;
    const lone = gotSwipes[0];
    return lone === undefined || opens(binding, lone, want.content);
  }
  if (gotSwipes.length !== wantSwipes.length || (got.swipe_id ?? 0) !== (want.swipeId ?? 0)) return false;
  const each = await Promise.all(wantSwipes.map((s, i) => opens(binding, gotSwipes[i] ?? "", s)));
  return each.every(Boolean);
}

// ── cancel ─────────────────────────────────────────────────────────────────

/**
 * Explicit cancel: soft-delete the half-made private COPY (never the
 * original). Not after `done`. The copy may be the only copy, so it is KEPT
 * unless that is proven false: never while a sent finalize's outcome is
 * unknown (the server may still be committing it — a fresh read of the
 * original proves nothing), and only after the original reads back whole.
 * Resolves whether the copy was deleted; rejects if the DELETE failed.
 */
export async function discardCopy(deps: Pick<MakePrivateDeps, "get" | "send">, run: MakePrivateRun): Promise<boolean> {
  const copy = run.copy;
  if (!copy || run.done || run.finalizeUnknown || run.finalizeEverUnknown) return false;
  try {
    const parsed = WireChatSchema.safeParse(await deps.get(chatSessionApi(run.originalRef)));
    if (!parsed.success || parsed.data.chat.private) return false;
  } catch {
    return false;
  }
  await deps.send("DELETE", chatSessionApi(copy.chatRef));
  run.copy = null;
  run.stored = 0;
  run.metaStored = false;
  run.verified = false;
  return true;
}
