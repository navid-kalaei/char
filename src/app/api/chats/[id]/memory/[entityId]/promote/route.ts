import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { promoteEntity, resolveEntityRef, MemoryError } from "@/lib/memory/chat-memory-entities";
import { resolveChatRef } from "@/lib/chat/chats";
import { privateChatResponse, isPrivateChat } from "@/lib/chat/private-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string; entityId: string }>;
}

// Promote a matured `character` entity UP into a real, reusable character card
// via the existing create pipeline (one-directional; the entity stays in the
// chat and records promotedTo). Ownership enforced inside the lib.
export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { id: rawChat, entityId: rawId } = await params;
  const chat = await resolveChatRef(userId, decodeURIComponent(rawChat));
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(chat)) return privateChatResponse("Memory");
  const entityId = await resolveEntityRef(userId, chat.id, decodeURIComponent(rawId));
  if (!entityId) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const { lineageId, entity } = await promoteEntity(userId, chat.id, entityId);
    return NextResponse.json({ lineageId, entity });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
