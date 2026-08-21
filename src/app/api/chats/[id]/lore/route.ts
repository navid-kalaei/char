import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import {
  readChatById,
  resolveChatRef,
} from "@/lib/chat/chats";
import { authoredLoreView } from "@/lib/lorebooks/lorebooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

// Read-only AUTHORED lore for a chat ([chatId]) — the lorebook entries that
// inject for this chat's character, surfaced in the in-chat Memory drawer
// alongside the dynamic entity store (roadmap memory doc §7.0). Identity comes
// only from the session (`withUser`); the chat is resolved under the caller's
// userId first (a foreign/unknown chatId is a 404), and the lore query is itself
// user-scoped — so one user can never read another's character lore here. Reuses
// `lorebooksForCharacter` via `authoredLoreView`: the SAME query the inference
// path runs, so this view can't drift from what actually injects.

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chatId = resolved.id;
  const chat = await readChatById(userId, chatId);
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // lineageId is the character identity the lorebook junction keys on; legacy
  // chats without one fall back to the pinned cardId (globals still apply).
  const characterId = chat.lineageId ?? chat.characterId;
  return NextResponse.json(await authoredLoreView(userId, characterId));
});
