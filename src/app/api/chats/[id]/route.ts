import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import { REPLY_TOKENS_CEILING } from "@/lib/prompts/context-budget";
import {
  addSwipe,
  clearChat,
  deleteChat,
  editMessage,
  readChatById,
  renameChat,
  resolveChatRef,
  selectSwipe,
  setAuthorsNote,
  setReplyTokensOverride,
  setMessageHidden,
  setSwipes,
  truncateMessages,
  MessageAddressError,
} from "@/lib/chat/chats";
import { archiveChat, restoreChat } from "@/lib/chat/chat-archive";
import { isChatDeleted } from "@/lib/chat/chat-trash";
import {
  MESSAGE_ID_REQUIRED_CODE,
  MESSAGE_MOVED_CODE,
  PLAINTEXT_REFUSED_CODE,
  PlaintextRefused,
  chatPatchIsCiphertext,
  isPrivateChat,
} from "@/lib/chat/private-chat";
import { purgeChat } from "@/lib/memory/vector-memory";
import {
  privateChatsEntitled,
  privatePassLapsedResponse,
  privateTurnRecentlyStarted,
} from "@/lib/privacy/entitlement";
import { rollbackEntities } from "@/lib/memory/chat-memory-entities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (
  _req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chatId = resolved.id;
  // Soft-deleted chats are permanently hidden — never serve one even by id.
  if (await isChatDeleted(userId, chatId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const chat = await readChatById(userId, chatId);
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ chat });
});

const PatchBodySchema = z.object({
  title: z.string().optional(),
  clear: z.boolean().optional(),
  /** Per-chat author's note override; "" clears it so the settings default applies. */
  authorsNote: z.string().optional(),
  /** Per-chat reply length (visible tokens): null clears (inherit), 0 = model max. */
  replyTokens: z.number().int().min(0).max(REPLY_TOKENS_CEILING).nullable().optional(),
  /** Archive (true) or restore (false) the chat — reversible, char-side only. */
  archived: z.boolean().optional(),
  /** Replace the text of the message at `editIndex`. */
  editIndex: z.number().optional(),
  editContent: z.string().optional(),
  /** Drop every message from this index onward (rewind / delete-from-here). */
  truncateFrom: z.number().optional(),
  /** Switch the active swipe of the character message at `index`. */
  selectSwipe: z.object({ index: z.number(), swipeId: z.number() }).optional(),
  /** Append a new swipe to the character message at `index` and activate it. */
  addSwipe: z.object({ index: z.number(), content: z.string() }).optional(),
  /** Replace the full swipe set of the character message at `index`. */
  setSwipes: z.object({ index: z.number(), swipes: z.array(z.string()), swipeId: z.number() }).optional(),
  /** Toggle the hidden-from-prompt flag on the message at `index`. */
  setHidden: z.object({ index: z.number(), hidden: z.boolean() }).optional(),
  /** The id of the message the index-addressed branch (`editIndex`, `addSwipe`,
   *  `setSwipes`, `selectSwipe`, `setHidden`) means. When present it must be
   *  the id at that index, checked inside the chat's lock — else 409
   *  `message_moved`, nothing written. REQUIRED on a private chat's text writes
   *  (`editIndex`, `addSwipe`, `setSwipes`): the ciphertext is sealed to it. */
  messageId: z.uuid().optional(),
});

export const PATCH = withUser(async (
  req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const parsed = await readJsonBody(req, PatchBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chatId = resolved.id;
  // A private chat stores ciphertext only: every text-bearing field must be an
  // `enc:v2:` envelope (a title / note may also be "" — clearing writes no
  // text). Checked up front over the WHOLE body, so a combined body can't slip
  // plaintext past a branch ordering; the store re-checks (PlaintextRefused).
  if (isPrivateChat(resolved) && !chatPatchIsCiphertext(body)) return plaintextRefused();
  // A lapsed Privacy Pass makes a private chat read-only (§11.2): every write
  // that changes its text or rewinds it is refused. Still allowed: archive,
  // selectSwipe, setHidden, replyTokens (no text) — and GET / DELETE. Except
  // the store of a turn that began before the lapse: a private swipe reply is
  // stored as `addSwipe`, a continue as `editIndex` (private-turn.ts), both
  // after the stream ends — the same in-flight window as the append route.
  if (
    isPrivateChat(resolved) &&
    patchWritesText(body) &&
    !(await privateChatsEntitled(userId)) &&
    !(patchIsReplyStore(body) && (await privateTurnRecentlyStarted(userId, chatId)))
  ) {
    return privatePassLapsedResponse();
  }
  try {
    if (typeof body.archived === "boolean") {
      if (body.archived) {
        await archiveChat(userId, chatId);
      } else {
        await restoreChat(userId, chatId);
      }
      return NextResponse.json({ chatId, archived: body.archived });
    }
    if (body.clear) {
      const chat = await clearChat(userId, chatId);
      // Wiped history → wipe its derived memory so stale recall can't resurface.
      await purgeChat(userId, chatId);
      await rollbackEntities(userId, chatId, 0); // drop ALL extracted entities
      return NextResponse.json({ chat });
    }
    if (typeof body.truncateFrom === "number") {
      const chat = await truncateMessages(userId, chatId, body.truncateFrom);
      // Indices shifted; rebuild the vector store from scratch next turn.
      await purgeChat(userId, chatId);
      // Drop extracted entities derived from the removed turns (pinned/user-
      // captured survive — they're canon).
      await rollbackEntities(userId, chatId, body.truncateFrom);
      return NextResponse.json({ chat });
    }
    if (body.selectSwipe || body.addSwipe || body.setSwipes) {
      const index =
        body.selectSwipe?.index ?? body.addSwipe?.index ?? body.setSwipes?.index;
      if (typeof index !== "number") {
        return NextResponse.json({ error: "Swipe index required" }, { status: 400 });
      }
      // Only the active swipe may live in the vector store. The swiped message
      // is almost always inside the protect window (never embedded) — but if
      // its old text WAS embedded, drop the collection so the stale version
      // can't resurface; the mutation resets vectorIndexedThrough to rebuild.
      const before = await readChatById(userId, chatId);
      const needsPurge = !!before && index < before.vectorIndexedThrough;
      // A swipe is a divergent timeline: if the swiped-away branch fed the entity
      // store, its facts are no longer canon. Roll them back when the message was
      // within the extracted window (§10.1). pinned/user entities survive.
      const needsEntityRollback = !!before && index < before.extractedThrough;
      let chat;
      if (body.addSwipe) {
        if (typeof body.addSwipe.content !== "string" || !body.addSwipe.content.trim()) {
          return NextResponse.json({ error: "Swipe content required" }, { status: 400 });
        }
        chat = await addSwipe(userId, chatId, index, body.addSwipe.content, body.messageId);
      } else if (body.selectSwipe) {
        chat = await selectSwipe(userId, chatId, index, body.selectSwipe.swipeId, body.messageId);
      } else {
        // Provably non-null: the enclosing `if` requires one of selectSwipe/
        // addSwipe/setSwipes, and the two prior branches eliminated the others.
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- guarded by the outer selectSwipe||addSwipe||setSwipes check; this else is the setSwipes branch
        const { swipes, swipeId } = body.setSwipes!;
        if (!Array.isArray(swipes) || typeof swipeId !== "number") {
          return NextResponse.json({ error: "swipes + swipeId required" }, { status: 400 });
        }
        chat = await setSwipes(userId, chatId, index, swipes, swipeId, body.messageId);
      }
      if (needsPurge) await purgeChat(userId, chatId);
      if (needsEntityRollback) await rollbackEntities(userId, chatId, index);
      return NextResponse.json({ chat });
    }
    if (body.setHidden) {
      const { index, hidden } = body.setHidden;
      if (typeof index !== "number" || typeof hidden !== "boolean") {
        return NextResponse.json({ error: "index + hidden required" }, { status: 400 });
      }
      const chat = await setMessageHidden(userId, chatId, index, hidden, body.messageId);
      // The prompt's view of this turn changed — rebuild recall from scratch
      // so toggled text can't resurface (mirrors the edit path).
      await purgeChat(userId, chatId);
      await rollbackEntities(userId, chatId, index);
      return NextResponse.json({ chat });
    }
    if (typeof body.editIndex === "number" && typeof body.editContent === "string") {
      const chat = await editMessage(userId, chatId, body.editIndex, body.editContent, body.messageId);
      await purgeChat(userId, chatId);
      await rollbackEntities(userId, chatId, body.editIndex);
      return NextResponse.json({ chat });
    }
    if (typeof body.title === "string") {
      const chat = await renameChat(userId, chatId, body.title);
      return NextResponse.json({ chat });
    }
    if (typeof body.authorsNote === "string") {
      const chat = await setAuthorsNote(userId, chatId, body.authorsNote);
      return NextResponse.json({ chat });
    }
    if (body.replyTokens !== undefined) {
      const chat = await setReplyTokensOverride(userId, chatId, body.replyTokens);
      return NextResponse.json({ chat });
    }
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  } catch (err) {
    if (err instanceof PlaintextRefused) return plaintextRefused();
    if (err instanceof MessageAddressError) {
      return err.reason === "moved"
        ? NextResponse.json(
            { error: "That message changed in another tab. Reload the chat.", code: MESSAGE_MOVED_CODE },
            { status: 409 },
          )
        : NextResponse.json(
            { error: "A private chat edit must name its message.", code: MESSAGE_ID_REQUIRED_CODE },
            { status: 400 },
          );
    }
    return NextResponse.json(
      { error: publicErrorMessage(err, "Could not update the chat. Try again.") },
      { status: 400 }
    );
  }
});

/** The PATCH fields a lapsed pass refuses on a private chat. Checked over the
 *  WHOLE body (not the branch that would run), so a combined body can't slip a
 *  text write past the branch order. */
function patchWritesText(body: z.infer<typeof PatchBodySchema>): boolean {
  return (
    body.clear === true ||
    body.truncateFrom !== undefined ||
    body.editIndex !== undefined ||
    body.addSwipe !== undefined ||
    body.setSwipes !== undefined ||
    body.title !== undefined ||
    body.authorsNote !== undefined
  );
}

/** Only the two shapes a finished turn stores its reply as (swipe → `addSwipe`,
 *  continue → `editIndex`) get the in-flight window — never a rewind, a clear,
 *  a title or a note. */
function patchIsReplyStore(body: z.infer<typeof PatchBodySchema>): boolean {
  return (
    (body.addSwipe !== undefined || body.editIndex !== undefined) &&
    body.clear !== true &&
    body.truncateFrom === undefined &&
    body.setSwipes === undefined &&
    body.title === undefined &&
    body.authorsNote === undefined
  );
}

function plaintextRefused(): Response {
  return NextResponse.json(
    { error: "A private chat stores only encrypted text.", code: PLAINTEXT_REFUSED_CODE },
    { status: 400 },
  );
}

export const DELETE = withUser(async (
  _req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chatId = resolved.id;
  await deleteChat(userId, chatId);
  await purgeChat(userId, chatId);
  return NextResponse.json({ ok: true });
});
