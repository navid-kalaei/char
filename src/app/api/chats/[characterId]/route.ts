import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
import { readJsonBody } from "@/lib/validation";
import {
  getActiveChatId,
  getOrCreateActiveChat,
  listChatsForCharacter,
  setActiveChat,
  setChatToCurrentSnapshot,
  startNewChat,
} from "@/lib/chats";
import { getCharacter } from "@/lib/characters";
import { recordEvent } from "@/lib/analytics-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The [characterId] route segment is a lineageId (the character identity).
// getCharacter is tolerant of legacy cardId values and resolves both to the
// lineage; character.id is the lineageId, character.cardId the current snapshot.

export const GET = withUser(async (
  _req,
  { params }: { params: Promise<{ characterId: string }> },
  userId
) => {
  const id = decodeURIComponent((await params).characterId);
  const character = await getCharacter(userId, id);
  const lineageId = character?.id ?? id;
  const chats = await listChatsForCharacter(userId, lineageId);
  const activeId = await getActiveChatId(userId, lineageId);
  return NextResponse.json({ chats, activeId });
});

const PostBodySchema = z.object({
  action: z.enum(["new", "activate", "use_latest"]).optional(),
  chatId: z.string().optional(),
});

export const POST = withUser(async (
  req,
  { params }: { params: Promise<{ characterId: string }> },
  userId
) => {
  const id = decodeURIComponent((await params).characterId);
  // Body is optional here (a bare POST get-or-creates the active chat), so an
  // empty/absent body is fine; only a present-but-malformed body is rejected.
  const parsed = await readJsonBody(req, PostBodySchema);
  const body = parsed.ok ? parsed.data : {};
  try {
    const character = await getCharacter(userId, id);
    if (!character) {
      return NextResponse.json({ error: "Character not found." }, { status: 404 });
    }
    const lineageId = character.id;
    if (body.action === "new") {
      const chat = await startNewChat(userId, lineageId, character.cardId, {
        seedFirstMessage: character.firstMessage ?? null,
        seedGreetings: character.alternateGreetings ?? [],
      });
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "new", character_id: character.cardId, chat_id: chat.id },
      });
      return NextResponse.json({ chat }, { status: 201 });
    }
    if (body.action === "activate" && body.chatId) {
      await setActiveChat(userId, lineageId, body.chatId);
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "resume", character_id: character.cardId, chat_id: body.chatId },
      });
      return NextResponse.json({ ok: true });
    }
    if (body.action === "use_latest" && body.chatId) {
      // Re-pin an existing chat to the lineage's current snapshot ("use latest").
      const chat = await setChatToCurrentSnapshot(userId, lineageId, body.chatId, character.cardId);
      return NextResponse.json({ chat });
    }
    const chat = await getOrCreateActiveChat(userId, lineageId, character.cardId, {
      seedFirstMessage: character.firstMessage ?? null,
      seedGreetings: character.alternateGreetings ?? [],
    });
    return NextResponse.json({ chat });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Could not update the chat. Try again.") },
      { status: 400 }
    );
  }
});
