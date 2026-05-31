import { NextResponse } from "next/server";
import {
  getActiveChatId,
  getOrCreateActiveChat,
  listChatsForCharacter,
  setActiveChat,
  startNewChat,
} from "@/lib/chats";
import { getCharacter } from "@/lib/characters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { characterId: string } }
) {
  const characterId = decodeURIComponent(params.characterId);
  const chats = await listChatsForCharacter(characterId);
  const activeId = await getActiveChatId(characterId);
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
  const characterId = decodeURIComponent(params.characterId);
  let body: PostBody = {};
  try {
    body = (await req.json()) as PostBody;
  } catch {
    // body optional
  }
  try {
    if (body.action === "new") {
      const character = await getCharacter(characterId);
      const chat = await startNewChat(characterId, {
        seedFirstMessage: character?.firstMessage ?? null,
      });
      return NextResponse.json({ chat }, { status: 201 });
    }
    if (body.action === "activate" && body.chatId) {
      await setActiveChat(characterId, body.chatId);
      return NextResponse.json({ ok: true });
    }
    const character = await getCharacter(characterId);
    const chat = await getOrCreateActiveChat(characterId, {
      seedFirstMessage: character?.firstMessage ?? null,
    });
    return NextResponse.json({ chat });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed" },
      { status: 400 }
    );
  }
}
