import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
import {
  getActiveChatId,
  getOrCreateActiveChat,
  listChatsForCharacter,
  setActiveChat,
  startNewChat,
} from "@/lib/chats";
import { getCharacter } from "@/lib/characters";
import { recordEvent } from "@/lib/analytics-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { characterId: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const characterId = decodeURIComponent(params.characterId);
  const chats = await listChatsForCharacter(userId, characterId);
  const activeId = await getActiveChatId(userId, characterId);
  return NextResponse.json({ chats, activeId });
}

interface PostBody {
  action?: "new" | "activate";
  chatId?: string;
}

export async function POST(
  req: Request,
  { params }: { params: { characterId: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const characterId = decodeURIComponent(params.characterId);
  let body: PostBody = {};
  try {
    body = (await req.json()) as PostBody;
  } catch {
    // body optional
  }
  try {
    if (body.action === "new") {
      const character = await getCharacter(userId, characterId);
      const chat = await startNewChat(userId, characterId, {
        seedFirstMessage: character?.firstMessage ?? null,
        seedGreetings: character?.alternateGreetings ?? [],
      });
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "new", character_id: characterId, chat_id: chat.id },
      });
      return NextResponse.json({ chat }, { status: 201 });
    }
    if (body.action === "activate" && body.chatId) {
      await setActiveChat(userId, characterId, body.chatId);
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "resume", character_id: characterId, chat_id: body.chatId },
      });
      return NextResponse.json({ ok: true });
    }
    const character = await getCharacter(userId, characterId);
    const chat = await getOrCreateActiveChat(userId, characterId, {
      seedFirstMessage: character?.firstMessage ?? null,
      seedGreetings: character?.alternateGreetings ?? [],
    });
    return NextResponse.json({ chat });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Could not update the chat. Try again.") },
      { status: 400 }
    );
  }
}
