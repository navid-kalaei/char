import { NextResponse } from "next/server";
import {
  clearChat,
  deleteChat,
  readChatById,
  renameChat,
} from "@/lib/chats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { chatId: string } }
) {
  const chat = await readChatById(decodeURIComponent(params.chatId));
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ chat });
}

interface PatchBody {
  title?: string;
  clear?: boolean;
}

export async function PATCH(
  req: Request,
  { params }: { params: { chatId: string } }
) {
  let body: PatchBody;
  try {
    body = (await req.json()) as PatchBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const chatId = decodeURIComponent(params.chatId);
  try {
    if (body.clear) {
      const chat = await clearChat(chatId);
      return NextResponse.json({ chat });
    }
    if (typeof body.title === "string") {
      const chat = await renameChat(chatId, body.title);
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
  await deleteChat(decodeURIComponent(params.chatId));
  return NextResponse.json({ ok: true });
}
