// Private (zero-access) chats — the browser's sequencing, as pure functions.
//
// Everything here is crypto + network ORDER: what is sealed with which binding,
// what is stored before what, what is sent to the model. No React, no WebCrypto
// and no fetch of its own — `seal`/`open`, `send`/`get` and `stream` are
// injected, so the rules below are unit-tested with fakes
// (`private-turn.test.ts`). The room (`use-private-chat.ts`) and the three
// "start a private chat" doors (`app/chats/[id]/private-start.tsx`) wire the
// real ones.
//
// The rules (docs/roadmap/engineering/private-encrypted-chats.md §5.2, §11.9 #8):
//   - Text the server STORES is only ever an `enc:v2:` envelope — sealed here.
//   - Text sent to the MODEL (the turn's `transcript`, the author's note) is the
//     decrypted plaintext — the server composes from it and stores none of it.
//   - The user's message is stored BEFORE the turn; a failed store sends nothing.
//   - The reply is sealed under the id the turn announced (`replyMessageId`) and
//     stored after the stream; a failed store keeps the text for a retry of the
//     STORE only (the model is never re-run for it).
//   - The oldest history that certainly cannot fit the model's budget is dropped
//     before sending (the platform body ceiling truncates past it), and the
//     caller is told how many — "show the edge".
//
// Binding ids: `chatRef` is the chat's SHORT ref. It is set once at creation and
// never changes, and it is the only chat id the browser ever holds (the create
// response, the list rows and the room all carry it; the uuid never crosses the
// wire, §10 A2). A message is bound to its browser-minted uuid; a message and
// all of its swipes share one binding (crypto.ts).

import { z } from "zod";
import type { Message } from "@/lib/chat/chat-message";
import type { TextBinding } from "@/lib/private-chat/crypto";
import {
  MAX_PRIVATE_TRANSCRIPT_CHARS,
  MAX_PRIVATE_TRANSCRIPT_MESSAGES,
  PrivateChatSeedSchema,
  type PrivateBudget,
  type PrivateMessage,
  type PrivateTurnBody,
  type PrivateTurnMode,
  MESSAGE_MOVED_CODE,
} from "@/lib/chat/private-chat";
import { characterChatsApi, chatSessionApi, privateChatMessagesApi } from "@/lib/api-urls";
import { messageSnippet } from "@/lib/chat/chat-snippet";
import { CHAT_TITLE_MAX } from "@/lib/community/validators";
import { STORED_ROLES } from "@/lib/inference/message-roles";
import { ApiError } from "@/lib/api-client";
import { assertNever } from "@/lib/utils";
import { applyTemplating } from "@/lib/prompts/templating";

// ── injected dependencies ──────────────────────────────────────────────────

export type Seal = (binding: TextBinding, plaintext: string) => Promise<string>;
export type Open = (binding: TextBinding, envelope: string) => Promise<string>;
/** A JSON request: resolves the response body, rejects (ApiError) on non-2xx. */
export type Send = (method: "POST" | "PATCH", url: string, body: unknown) => Promise<unknown>;

export interface StoreDeps {
  seal: Seal;
  send: Send;
}

/** The private turn body the browser sends (the test-only fake switch omitted). */
export type PrivateTurnRequest = Omit<PrivateTurnBody, "fakeInference">;
type TranscriptEntry = PrivateTurnRequest["transcript"][number];

export function messageBinding(chatRef: string, messageId: string): TextBinding {
  return { chatRef, kind: "message", messageId };
}

// ── decrypting what the server holds ───────────────────────────────────────

/** One stored message as the room's server component passes it: ciphertext,
 *  untouched. `id` is absent only on a row no private write path makes. */
export const StoredPrivateMessageSchema = z.object({
  id: z.string().optional(),
  role: z.enum(STORED_ROLES),
  content: z.string(),
  swipes: z.array(z.string()).optional(),
  swipeId: z.number().int().nonnegative().optional(),
  hidden: z.boolean().optional(),
  at: z.number().optional(),
});
export type StoredPrivateMessage = z.infer<typeof StoredPrivateMessageSchema>;

/** Messages opened per batch before yielding to the event loop. */
export const DECRYPT_BATCH = 48;

export interface Decrypted {
  messages: Message[];
  /** Ids of messages that did not open (shown as a placeholder, never sent). */
  undecryptable: string[];
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Open every message (and swipe). A message that fails is kept in its place
 *  with empty text and listed in `undecryptable` — never raw ciphertext, never
 *  dropped. Works in batches, yielding between them, and stops (rejecting with
 *  the abort reason) once `signal` aborts. */
export async function decryptMessages(
  chatRef: string,
  stored: readonly StoredPrivateMessage[],
  open: Open,
  { signal, batch = DECRYPT_BATCH, pause = yieldToEventLoop }: { signal?: AbortSignal; batch?: number; pause?: () => Promise<void> } = {},
): Promise<Decrypted> {
  const messages: Message[] = [];
  const undecryptable: string[] = [];
  for (let start = 0; start < stored.length; start += batch) {
    signal?.throwIfAborted();
    const chunk = stored.slice(start, start + batch);
    const opened = await Promise.all(chunk.map((m, i) => openOne(chatRef, m, start + i, open)));
    signal?.throwIfAborted();
    for (const o of opened) {
      messages.push(o.message);
      if (o.failed) undecryptable.push(o.id);
    }
    if (start + batch < stored.length) await pause();
  }
  return { messages, undecryptable };
}

async function openOne(
  chatRef: string,
  m: StoredPrivateMessage,
  index: number,
  open: Open,
): Promise<{ message: Message; id: string; failed: boolean }> {
  const base = { role: m.role, ...(m.hidden ? { hidden: true } : {}), ...(m.at !== undefined ? { at: m.at } : {}) };
  // Without an id there is no binding to open it under.
  const id = m.id ?? `unbound-${index}`;
  const failed = { message: { ...base, id, content: "" }, id, failed: true };
  if (!m.id) return failed;
  const binding = messageBinding(chatRef, m.id);
  try {
    const [content, swipes] = await Promise.all([
      open(binding, m.content),
      m.swipes ? Promise.all(m.swipes.map((s) => open(binding, s))) : Promise.resolve(undefined),
    ]);
    const message: Message = {
      ...base,
      content,
      ...(swipes ? { swipes, swipeId: m.swipeId ?? 0 } : {}),
    };
    return { message: { ...message, id }, id, failed: false };
  } catch {
    return failed;
  }
}

/** A title / note: "" stays "" (nothing stored); null = did not open. */
export async function openOptional(open: Open, binding: TextBinding, envelope: string): Promise<string | null> {
  if (!envelope) return "";
  try {
    return await open(binding, envelope);
  } catch {
    return null;
  }
}

// ── storing ─────────────────────────────────────────────────────────────────

/** A message to store, in plaintext; sealed by `storeMessages`. */
export interface PlainStoredMessage {
  id: string;
  role: Message["role"];
  content: string;
  hidden?: boolean;
  swipes?: string[];
  swipeId?: number;
}

/** Seal one message under its own binding. With ≥2 swipes, `content` is the
 *  SAME envelope string as the active swipe (the store's invariant). */
export async function sealMessage(seal: Seal, chatRef: string, m: PlainStoredMessage): Promise<PrivateMessage> {
  const binding = messageBinding(chatRef, m.id);
  const hidden = m.hidden ? { hidden: true } : {};
  const swipes = m.swipes && m.swipes.length >= 2 ? m.swipes : null;
  const swipeId = m.swipeId ?? 0;
  if (swipes && swipeId < swipes.length) {
    const sealed = await Promise.all(swipes.map((s) => seal(binding, s)));
    const content = sealed[swipeId];
    if (content !== undefined) return { id: m.id, role: m.role, content, swipes: sealed, swipeId, ...hidden };
  }
  return { id: m.id, role: m.role, content: await seal(binding, m.content), ...hidden };
}

/** Seal and append, in order. Rejects when the server refuses. */
export async function storeMessages(
  deps: StoreDeps,
  chatRef: string,
  messages: readonly PlainStoredMessage[],
): Promise<void> {
  const sealed = await Promise.all(messages.map((m) => sealMessage(deps.seal, chatRef, m)));
  await deps.send("POST", privateChatMessagesApi(chatRef), { messages: sealed });
}

/** A Message from the room → what `storeMessages` takes (null: no id). */
export function toPlainStored(m: Message): PlainStoredMessage | null {
  const id = m.id;
  if (!id) return null;
  return {
    id,
    role: m.role,
    content: m.content,
    ...(m.hidden ? { hidden: true } : {}),
    ...(m.swipes ? { swipes: m.swipes, swipeId: m.swipeId ?? 0 } : {}),
  };
}

/** 409 code of an index-addressed PATCH whose `messageId` is no longer the
 *  message at that index (the chat changed in another tab); nothing written.
 *  ponytail: the literal until the server exports its constant — then import it. */
export { MESSAGE_MOVED_CODE };

export function isMessageMoved(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === MESSAGE_MOVED_CODE;
}

/** PATCH the chat with these fields; text fields are sealed by the caller.
 *  Every index-addressed write also names the message (`messageId`), so a
 *  stale index is refused instead of overwriting another message. */
function patchChat(deps: StoreDeps, chatRef: string, body: Record<string, unknown>): Promise<unknown> {
  return deps.send("PATCH", chatSessionApi(chatRef), body);
}

/** Replace a message's text (edit, continue). */
export async function patchContent(deps: StoreDeps, chatRef: string, index: number, id: string, text: string) {
  await patchChat(deps, chatRef, {
    messageId: id,
    editIndex: index,
    editContent: await deps.seal(messageBinding(chatRef, id), text),
  });
}

/** Add one alternative to a message (swipe). */
export async function patchAddSwipe(deps: StoreDeps, chatRef: string, index: number, id: string, text: string) {
  await patchChat(deps, chatRef, {
    messageId: id,
    addSwipe: { index, content: await deps.seal(messageBinding(chatRef, id), text) },
  });
}

/** Replace a message's whole swipe set (idempotent — the retry of a swipe). */
export async function patchSetSwipes(
  deps: StoreDeps,
  chatRef: string,
  index: number,
  id: string,
  swipes: readonly string[],
  swipeId: number,
) {
  const binding = messageBinding(chatRef, id);
  await patchChat(deps, chatRef, {
    messageId: id,
    setSwipes: { index, swipes: await Promise.all(swipes.map((s) => deps.seal(binding, s))), swipeId },
  });
}

/** Rename. "" clears the title (writes no text). */
export async function patchTitle(deps: StoreDeps, chatRef: string, title: string) {
  await patchChat(deps, chatRef, {
    title: title ? await deps.seal({ chatRef, kind: "title" }, title) : "",
  });
}

/** The title a chat takes from its first user message — the rule the server
 *  applies to a normal chat (`deriveTitle` in chats.ts). */
export function deriveTitle(firstUserText: string): string {
  return messageSnippet(firstUserText, CHAT_TITLE_MAX - 1);
}

// ── writes that failed, and their retry ────────────────────────────────────

/** What a failed write was: append the message, replace its text, or replace
 *  its swipe set. Each is re-derived from the message's CURRENT state at retry
 *  time, so a retry is idempotent and never resends a stale copy. */
export type PendingWrite = "append" | "content" | "swipes";

/** The append was refused because that id already exists — i.e. an earlier
 *  attempt did land and only its response was lost. */
function alreadyStored(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === "message_id_conflict";
}

/**
 * Retry every pending write, in message order (so an append lands before a
 * later message's index-addressed patch). Stops at the first failure.
 * Returns the ids now saved and the id that failed, if any.
 */
export async function flushPending(
  deps: StoreDeps,
  chatRef: string,
  messages: readonly Message[],
  pending: ReadonlyMap<string, PendingWrite>,
): Promise<{ saved: string[]; failed: string | null; error: unknown }> {
  const saved: string[] = [];
  for (const [index, m] of messages.entries()) {
    const id = m.id;
    const kind = id ? pending.get(id) : undefined;
    if (!id || !kind) continue;
    try {
      await runWrite(deps, chatRef, index, m, id, kind);
      saved.push(id);
    } catch (err) {
      if (kind === "append" && alreadyStored(err)) {
        saved.push(id);
        continue;
      }
      return { saved, failed: id, error: err };
    }
  }
  // A pending id whose message is gone (deleted, rolled back) is moot.
  for (const id of pending.keys()) {
    if (!messages.some((m) => m.id === id) && !saved.includes(id)) saved.push(id);
  }
  return { saved, failed: null, error: null };
}

async function runWrite(deps: StoreDeps, chatRef: string, index: number, m: Message, id: string, kind: PendingWrite) {
  switch (kind) {
    case "append": {
      const plain = toPlainStored(m);
      if (plain) await storeMessages(deps, chatRef, [plain]);
      return;
    }
    case "content":
      return patchContent(deps, chatRef, index, id, m.content);
    case "swipes":
      if (m.swipes && m.swipes.length > 0) {
        return patchSetSwipes(deps, chatRef, index, id, m.swipes, Math.min(m.swipeId ?? 0, m.swipes.length - 1));
      }
      return patchContent(deps, chatRef, index, id, m.content);
    default:
      return assertNever(kind);
  }
}

// ── the transcript, and trimming it ────────────────────────────────────────

/**
 * The plaintext history the model gets for one turn. Hidden messages are left
 * out (the composer would skip them anyway — sending them is bytes for
 * nothing); a message that did not decrypt is left out and counted. `swipe`
 * drops the reply being re-rolled (the server takes the transcript as given).
 */
export function buildTranscript(
  history: readonly Message[],
  undecryptable: ReadonlySet<string>,
  mode: PrivateTurnMode,
): { transcript: TranscriptEntry[]; skipped: number } {
  const source = mode === "swipe" ? history.slice(0, -1) : history;
  const transcript: TranscriptEntry[] = [];
  let skipped = 0;
  for (const m of source) {
    const id = m.id;
    if (id && undecryptable.has(id)) {
      skipped++;
      continue;
    }
    if (m.hidden) continue;
    transcript.push({ role: m.role, content: m.content });
  }
  return { transcript, skipped };
}

/** What one turn may carry: `null` budget (could not load) falls back to the
 *  wire ceilings, which still keep the body under the platform limit. */
export function transcriptLimits(budget: PrivateBudget | null, noteChars: number): { chars: number; messages: number } {
  const wireChars = (budget?.maxTranscriptChars ?? MAX_PRIVATE_TRANSCRIPT_CHARS) - noteChars;
  const modelChars = budget ? budget.inputBudgetTokens * budget.charsPerTokenCeiling : Infinity;
  return {
    chars: Math.max(0, Math.min(wireChars, modelChars)),
    messages: budget?.maxTranscriptMessages ?? MAX_PRIVATE_TRANSCRIPT_MESSAGES,
  };
}

/** Drop the OLDEST entries until the rest fit. The newest entry is always
 *  kept (it is the turn being answered). */
export function trimTranscript(
  transcript: readonly TranscriptEntry[],
  limits: { chars: number; messages: number },
): { transcript: TranscriptEntry[]; dropped: number } {
  let chars = 0;
  let keep = 0;
  for (let i = transcript.length - 1; i >= 0; i--) {
    const len = transcript[i]?.content.length ?? 0;
    if (keep > 0 && (keep >= limits.messages || chars + len > limits.chars)) break;
    chars += len;
    keep++;
  }
  const dropped = transcript.length - keep;
  return { transcript: transcript.slice(dropped), dropped };
}

// ── one private turn ───────────────────────────────────────────────────────

export interface TurnDeps extends StoreDeps {
  newId(): string;
  /** The model's budget for this chat, or null when it could not be loaded. */
  budget(): Promise<PrivateBudget | null>;
  /** Run the turn and stream it into the room; resolves the final reply text
   *  (null/"" = no usable reply — the stream already reported why). */
  stream(body: PrivateTurnRequest): Promise<string | null>;
}

export type TurnPlan =
  /** A new user message (`newUser`), or "generate the missing reply". */
  | { mode: "reply"; newUser?: { id: string; text: string; deriveTitle: boolean } }
  /** Re-roll the last message (a character reply) as a new alternative. */
  | { mode: "swipe" }
  /** Extend the last message (a character reply) in place. */
  | { mode: "continue" };

export interface TurnInput {
  chatRef: string;
  /** The room's messages BEFORE this turn touched them (no placeholder). */
  history: readonly Message[];
  undecryptable: ReadonlySet<string>;
  /** The decrypted author's note ("" = none). */
  note: string;
  plan: TurnPlan;
}

export interface TurnEdge {
  /** Oldest messages this browser did not send because they cannot fit. */
  dropped: number;
  /** Messages left out because they did not decrypt. */
  skipped: number;
}

export type TurnResult =
  | { kind: "user_not_stored"; error: unknown }
  | { kind: "invalid" }
  | { kind: "no_reply"; edge: TurnEdge; title?: string }
  | { kind: "saved"; replyId: string; text: string; edge: TurnEdge; title?: string }
  | { kind: "reply_not_saved"; replyId: string; text: string; write: PendingWrite; edge: TurnEdge; title?: string }
  /** The swiped / continued message moved (another tab): nothing written, and
   *  retrying would only be refused again — the room reloads instead. */
  | { kind: "message_moved"; edge: TurnEdge; title?: string };

/**
 * The sequencing of every private turn mode (see the header for the rules):
 *
 *   reply+newUser: store the user message → (title, best effort) → transcript
 *                  → trim → stream → append the reply under `replyMessageId`.
 *   reply:         transcript → trim → stream → append the reply.
 *   swipe:         transcript minus the last reply → trim → stream →
 *                  PATCH addSwipe on that message, sealed with ITS binding.
 *   continue:      transcript → trim → stream (the joined text) →
 *                  PATCH editContent of that message.
 */
export async function runPrivateTurn(deps: TurnDeps, input: TurnInput): Promise<TurnResult> {
  const { chatRef, plan } = input;
  let history = input.history;
  let titleWrite: Promise<string | undefined> = Promise.resolve(undefined);

  if (plan.mode === "reply" && plan.newUser) {
    const { id, text } = plan.newUser;
    try {
      await storeMessages(deps, chatRef, [{ id, role: "user", content: text }]);
    } catch (error) {
      return { kind: "user_not_stored", error };
    }
    history = [...history, { id, role: "user", content: text }];
    if (plan.newUser.deriveTitle) {
      const derived = deriveTitle(text);
      // Best effort, beside the turn: a chat without a title still works (the
      // list says "Private chat"), and nothing about the turn depends on it.
      if (derived) titleWrite = patchTitle(deps, chatRef, derived).then(() => derived, () => undefined);
    }
  }

  const lastIndex = history.length - 1;
  const last = history[lastIndex];
  const target = plan.mode === "reply" ? null : last;
  const targetId = target?.id;
  if (target && (!targetId || target.role !== "character")) return { kind: "invalid" };

  const built = buildTranscript(history, input.undecryptable, plan.mode);
  const limits = transcriptLimits(await deps.budget(), input.note.length);
  const { transcript, dropped } = trimTranscript(built.transcript, limits);
  const edge: TurnEdge = { dropped, skipped: built.skipped };
  if (transcript.length === 0) return { kind: "invalid" };

  const replyId = targetId ?? deps.newId();
  const text = await deps.stream({
    transcript,
    mode: plan.mode,
    ...(input.note ? { authorsNote: input.note } : {}),
    replyMessageId: replyId,
  });
  const title = await titleWrite;
  if (!text) return { kind: "no_reply", edge, ...(title ? { title } : {}) };

  const write: PendingWrite = plan.mode === "reply" ? "append" : plan.mode === "swipe" ? "swipes" : "content";
  try {
    switch (plan.mode) {
      case "reply":
        await storeMessages(deps, chatRef, [{ id: replyId, role: "character", content: text }]);
        break;
      case "swipe":
        await patchAddSwipe(deps, chatRef, lastIndex, replyId, text);
        break;
      case "continue":
        await patchContent(deps, chatRef, lastIndex, replyId, text);
        break;
      default:
        return assertNever(plan);
    }
  } catch (err) {
    if (isMessageMoved(err)) return { kind: "message_moved", edge, ...(title ? { title } : {}) };
    return { kind: "reply_not_saved", replyId, text, write, edge, ...(title ? { title } : {}) };
  }
  return { kind: "saved", replyId, text, edge, ...(title ? { title } : {}) };
}

// ── starting a private chat ────────────────────────────────────────────────

/** The create response, as much of it as the browser reads. */
export const PrivateChatCreatedSchema = z.object({
  chat: z.object({ id: z.string(), private: z.boolean(), wrappedDek: z.string().nullable() }),
  seed: PrivateChatSeedSchema.optional(),
});

export interface CreateDeps {
  /** Resolve `{{char}}` / `{{user}}` in the opener before it is sealed, the
   *  way the room renders it (`applyTemplating`). Absent: sealed as the card
   *  wrote it (the room still resolves it when it renders). */
  names?: { charName: string; userName: string };
  send: Send;
  newId(): string;
  /** A fresh chat key, wrapped by the master key. */
  newWrappedDek(): Promise<string>;
  /** A sealer for this chat, opened from ITS wrapped key. */
  sealerFor(chatRef: string, wrappedDek: string): Promise<Seal>;
}

/**
 * Create a private chat and store its opener. Rejects when the chat could not
 * be created. An opener that fails to store does NOT fail the start — the chat
 * exists and is valid (empty); `openerStored` says which.
 *
 * The response's `wrappedDek` is the one used: an empty private draft may be
 * reused and then carries ITS key, not the one this call sent.
 */
export async function createPrivateChat(
  deps: CreateDeps,
  { characterRef, cardId }: { characterRef: string; cardId?: string },
): Promise<{ chatRef: string; openerStored: boolean }> {
  const wrappedDek = await deps.newWrappedDek();
  const raw = await deps.send("POST", characterChatsApi(characterRef), {
    action: "new",
    private: true,
    wrappedDek,
    ...(cardId ? { cardId } : {}),
  });
  const parsed = PrivateChatCreatedSchema.safeParse(raw);
  const wrapped = parsed.success && parsed.data.chat.private ? parsed.data.chat.wrappedDek : null;
  if (!parsed.success || !wrapped) throw new Error("The server did not return a private chat.");
  const { chat, seed } = parsed.data;
  const chatRef = chat.id;
  const resolve = (text: string) =>
    deps.names ? applyTemplating(text, deps.names.charName, deps.names.userName) : text;
  const first = seed?.firstMessage?.trim() ? resolve(seed.firstMessage) : null;
  if (!first) return { chatRef, openerStored: true };
  const alternates = (seed?.alternateGreetings ?? []).filter((g) => g.trim().length > 0).map(resolve);
  try {
    const seal = await deps.sealerFor(chatRef, wrapped);
    await storeMessages({ seal, send: deps.send }, chatRef, [
      {
        id: deps.newId(),
        role: "character",
        content: first,
        ...(alternates.length > 0 ? { swipes: [first, ...alternates], swipeId: 0 } : {}),
      },
    ]);
    return { chatRef, openerStored: true };
  } catch {
    return { chatRef, openerStored: false };
  }
}
