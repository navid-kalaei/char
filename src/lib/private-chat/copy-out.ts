// "Copy into a normal chat" (§11.2/§11.3) — the browser decrypts a private
// chat and creates a NEW normal chat from the plaintext. Explicit, one-way;
// the private original stays. Allowed while the pass is lapsed: it needs only
// the keys. Pure: no WebCrypto/fetch here (`use-copy-out.ts` injects them).
//
// The plaintext goes to ONE route, `chatCopyToNormalApi`, and nowhere else.

import { z } from "zod";
import type { Message } from "@/lib/chat/chat-message";
import { STORED_ROLES } from "@/lib/inference/message-roles";
import type { CopyToNormalBody } from "@/lib/chat/private-chat";
import { chatCopyToNormalApi, chatSessionApi } from "@/lib/api-urls";
import { ApiError, NetworkError } from "@/lib/api-client";
import { normalizeMessage } from "@/lib/private-chat/make-private";
import { decryptMessages, openOptional, type Open } from "@/lib/private-chat/private-turn";

/** The room's decrypted state, when the caller already holds it. */
export interface DecryptedChat {
  messages: readonly Message[];
  undecryptable: ReadonlySet<string>;
  /** null = no title, or it did not open. */
  title: string | null;
  /** The author's note; absent/null = none, or it did not open (then the copy
   *  has none — the settings default applies). */
  authorsNote?: string | null;
}

export interface CopyOutDeps {
  get(url: string): Promise<unknown>;
  send(method: "POST", url: string, body: unknown): Promise<unknown>;
  /** Open for this chat, from its wrapped key. Rejects when locked. */
  openerFor(chatRef: string, wrappedDek: string): Promise<Open>;
  signal?: AbortSignal;
}

export type CopyOutResult = { ok: true; chatRef: string } | { ok: false; message: string; code?: string; unreadable?: number };

const StoredChatSchema = z.object({
  chat: z.object({
    title: z.string(),
    authorsNote: z.string().optional(),
    wrappedDek: z.string().nullable(),
    messages: z.array(
      z.object({
        id: z.string().optional(),
        role: z.enum(STORED_ROLES),
        content: z.string(),
        swipes: z.array(z.string()).optional(),
        swipe_id: z.number().int().nonnegative().optional(),
        hidden: z.boolean().optional(),
        at: z.number().optional(),
      }),
    ),
  }),
});
const CreatedSchema = z.object({ chat: z.object({ id: z.string() }) });

const FAILED = "Couldn’t copy this chat into a normal chat.";

/** Read + decrypt the private chat from the server (no room state at hand). */
async function load(deps: CopyOutDeps, chatRef: string): Promise<DecryptedChat> {
  const parsed = StoredChatSchema.safeParse(await deps.get(chatSessionApi(chatRef)));
  const wrappedDek = parsed.success ? parsed.data.chat.wrappedDek : null;
  if (!parsed.success || !wrappedDek) throw new Error(FAILED);
  const open = await deps.openerFor(chatRef, wrappedDek);
  const { chat } = parsed.data;
  const [room, title, authorsNote] = await Promise.all([
    decryptMessages(
      chatRef,
      chat.messages.map((m) => ({ ...m, ...(m.swipe_id !== undefined ? { swipeId: m.swipe_id } : {}) })),
      open,
      deps.signal ? { signal: deps.signal } : {},
    ),
    openOptional(open, { chatRef, kind: "title" }, chat.title),
    openOptional(open, { chatRef, kind: "note" }, chat.authorsNote ?? ""),
  ]);
  return { messages: room.messages, undecryptable: new Set(room.undecryptable), title, authorsNote };
}

/**
 * Build the plaintext body and create the normal copy. Messages that did not
 * decrypt are refused (with their count) unless `skipUnreadable` — never
 * silently dropped, never sent as their ciphertext or a placeholder.
 */
export async function copyToNormal(
  deps: CopyOutDeps,
  { chatRef, decrypted, skipUnreadable = false }: { chatRef: string; decrypted?: DecryptedChat; skipUnreadable?: boolean },
): Promise<CopyOutResult> {
  try {
    const chat = decrypted ?? (await load(deps, chatRef));
    const unreadable = chat.messages.filter((m) => m.id !== undefined && chat.undecryptable.has(m.id));
    if (unreadable.length > 0 && !skipUnreadable) {
      const n = unreadable.length;
      return {
        ok: false,
        code: "unreadable",
        unreadable: n,
        message: `${n} message${n === 1 ? "" : "s"} in this chat couldn’t be decrypted. Copy without ${n === 1 ? "it" : "them"}?`,
      };
    }
    const messages = chat.messages
      .filter((m) => !unreadable.includes(m))
      .map((m) => normalizeMessage(m));
    if (messages.length === 0) return { ok: false, code: "empty", message: "There’s nothing in this chat to copy." };
    deps.signal?.throwIfAborted();
    const body: CopyToNormalBody = {
      title: chat.title ?? "",
      ...(chat.authorsNote ? { authorsNote: chat.authorsNote } : {}),
      messages,
    };
    const raw = await deps.send("POST", chatCopyToNormalApi(chatRef), body);
    const created = CreatedSchema.safeParse(raw);
    if (!created.success) return { ok: false, code: "bad_response", message: FAILED };
    return { ok: true, chatRef: created.data.chat.id };
  } catch (err) {
    if (deps.signal?.aborted) return { ok: false, code: "aborted", message: "Stopped." };
    if (err instanceof ApiError || err instanceof NetworkError) {
      return { ok: false, message: `${FAILED} ${err.message}`, ...(err instanceof ApiError && err.code ? { code: err.code } : {}) };
    }
    return { ok: false, message: FAILED };
  }
}
