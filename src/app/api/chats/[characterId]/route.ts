import { z } from "zod";
import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
import { readJsonBody } from "@/lib/validation";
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

const PostBodySchema = z.object({
  action: z.enum(["new", "activate"]).optional(),
  chatId: z.string().optional(),
});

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
  // Body is optional here (a bare POST get-or-creates the active chat), so an
  // empty/absent body is fine; only a present-but-malformed body is rejected.
  const parsed = await readJsonBody(req, PostBodySchema);
  const body = parsed.ok ? parsed.data : {};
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
