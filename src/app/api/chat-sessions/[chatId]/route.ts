import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
import {
  addSwipe,
  clearChat,
  deleteChat,
  editMessage,
  readChatById,
  renameChat,
  selectSwipe,
  setAuthorsNote,
  setMessageHidden,
  setSwipes,
  truncateMessages,
} from "@/lib/chats";
import { archiveChat, restoreChat } from "@/lib/chat-archive";
import { isChatDeleted } from "@/lib/chat-trash";
import { purgeChat } from "@/lib/vector-memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { chatId: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const chatId = decodeURIComponent(params.chatId);
  // Soft-deleted chats are permanently hidden — never serve one even by id.
  if (await isChatDeleted(userId, chatId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const chat = await readChatById(userId, chatId);
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ chat });
}

interface PatchBody {
  title?: string;
  clear?: boolean;
  /** Per-chat author's note override; "" clears it so the settings default applies. */
  authorsNote?: string;
  /** Archive (true) or restore (false) the chat — reversible, char-side only. */
  archived?: boolean;
  /** Replace the text of the message at `editIndex`. */
  editIndex?: number;
  editContent?: string;
  /** Drop every message from this index onward (rewind / delete-from-here). */
  truncateFrom?: number;
  /** Switch the active swipe of the character message at `index`. */
  selectSwipe?: { index: number; swipeId: number };
  /** Append a new swipe to the character message at `index` and activate it. */
  addSwipe?: { index: number; content: string };
  /** Replace the full swipe set of the character message at `index` (greeting
   * hydration for chats that predate seeded greeting swipes). */
  setSwipes?: { index: number; swipes: string[]; swipeId: number };
  /** Toggle the hidden-from-prompt flag on the message at `index` (ST's
   * "exclude message from prompt": still shown in the chat, invisible to the
   * model). */
  setHidden?: { index: number; hidden: boolean };
}

export async function PATCH(
  req: Request,
  { params }: { params: { chatId: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: PatchBody;
  try {
    body = (await req.json()) as PatchBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const chatId = decodeURIComponent(params.chatId);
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
      // Wiped history → wipe its memory store so stale recall can't resurface.
      await purgeChat(userId, chatId);
      return NextResponse.json({ chat });
    }
    if (typeof body.truncateFrom === "number") {
      const chat = await truncateMessages(userId, chatId, body.truncateFrom);
      // Indices shifted; rebuild the vector store from scratch next turn.
      await purgeChat(userId, chatId);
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
      let chat;
      if (body.addSwipe) {
        if (typeof body.addSwipe.content !== "string" || !body.addSwipe.content.trim()) {
          return NextResponse.json({ error: "Swipe content required" }, { status: 400 });
        }
        chat = await addSwipe(userId, chatId, index, body.addSwipe.content);
      } else if (body.selectSwipe) {
        chat = await selectSwipe(userId, chatId, index, body.selectSwipe.swipeId);
      } else {
        const { swipes, swipeId } = body.setSwipes!;
        if (!Array.isArray(swipes) || typeof swipeId !== "number") {
          return NextResponse.json({ error: "swipes + swipeId required" }, { status: 400 });
        }
        chat = await setSwipes(userId, chatId, index, swipes, swipeId);
      }
      if (needsPurge) await purgeChat(userId, chatId);
      return NextResponse.json({ chat });
    }
    if (body.setHidden) {
      const { index, hidden } = body.setHidden;
      if (typeof index !== "number" || typeof hidden !== "boolean") {
        return NextResponse.json({ error: "index + hidden required" }, { status: 400 });
      }
      const chat = await setMessageHidden(userId, chatId, index, hidden);
      // The prompt's view of this turn changed — rebuild recall from scratch
      // so toggled text can't resurface (mirrors the edit path).
      await purgeChat(userId, chatId);
      return NextResponse.json({ chat });
    }
    if (typeof body.editIndex === "number" && typeof body.editContent === "string") {
      const chat = await editMessage(userId, chatId, body.editIndex, body.editContent);
      await purgeChat(userId, chatId);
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
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Could not update the chat. Try again.") },
      { status: 400 }
    );
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: { chatId: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const chatId = decodeURIComponent(params.chatId);
  await deleteChat(userId, chatId);
  await purgeChat(userId, chatId);
  return NextResponse.json({ ok: true });
}
