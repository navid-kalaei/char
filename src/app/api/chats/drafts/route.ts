import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { clearableDraftIds } from "@/lib/chat/chat-list-page";
import { deleteChat } from "@/lib/chat/chats";
import { purgeChat } from "@/lib/memory/vector-memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Clear drafts": delete every unused draft over the user's WHOLE history —
 * the server picks the ids (`clearableDraftIds`), never the page the browser
 * holds — and never a character's active chat. Each one goes through the same
 * soft delete as `DELETE /api/chats/[id]`.
 */
export const DELETE = withUser(async (_req, _ctx, userId) => {
  const ids = await clearableDraftIds(userId);
  for (const id of ids) {
    await deleteChat(userId, id);
    await purgeChat(userId, id);
  }
  return NextResponse.json({ deleted: ids.length });
});
