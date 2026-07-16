import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import {
  getActiveChatId,
  getOrCreateActiveChat,
  listChatsForCharacter,
  setActiveChat,
  setChatToCurrentSnapshot,
  startNewChat,
} from "@/lib/chat/chats";
import { getCharacter, getCharacterSnapshot } from "@/lib/characters/characters";
import { recordEvent } from "@/lib/analytics/analytics-events";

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
  // Pin a NEW chat to a specific (historical) version instead of the current
  // snapshot. Only honoured with action: "new".
  cardId: z.string().min(1).optional(),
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
      // Optionally pin to a specific historical version. getCharacterSnapshot
      // validates the cardId belongs to this lineage's history and yields THAT
      // version's greeting/first-message (so the chat opens with the right seed).
      const pinned =
        body.cardId && body.cardId !== character.cardId
          ? await getCharacterSnapshot(userId, lineageId, body.cardId)
          : character;
      if (!pinned) {
        return NextResponse.json({ error: "Version not found." }, { status: 404 });
      }
      const chat = await startNewChat(userId, lineageId, pinned.cardId, {
        seedFirstMessage: pinned.firstMessage ?? null,
        seedGreetings: pinned.alternateGreetings ?? [],
        // One-time seed of the card's built-in canon into the memory store so the
        // extractor extends the protagonist rather than duplicating it.
        seedCanon: {
          name: pinned.name,
          description: pinned.description,
          personality: pinned.personality,
          scenario: pinned.scenario,
        },
      });
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "new", character_id: pinned.cardId, chat_id: chat.id },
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
      seedCanon: {
        name: character.name,
        description: character.description,
        personality: character.personality,
        scenario: character.scenario,
      },
    });
    return NextResponse.json({ chat });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Could not update the chat. Try again.") },
      { status: 400 }
    );
  }
});
