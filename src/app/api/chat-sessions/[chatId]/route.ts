import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import {
  clearChat,
  deleteChat,
  editMessage,
  readChatById,
  renameChat,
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
  /** Archive (true) or restore (false) the chat — reversible, loob-side only. */
  archived?: boolean;
  /** Replace the text of the message at `editIndex`. */
  editIndex?: number;
  editContent?: string;
  /** Drop every message from this index onward (rewind / delete-from-here). */
  truncateFrom?: number;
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
    if (typeof body.editIndex === "number" && typeof body.editContent === "string") {
      const chat = await editMessage(userId, chatId, body.editIndex, body.editContent);
      await purgeChat(userId, chatId);
      return NextResponse.json({ chat });
    }
    if (typeof body.title === "string") {
      const chat = await renameChat(userId, chatId, body.title);
      return NextResponse.json({ chat });
    }
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed" },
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
