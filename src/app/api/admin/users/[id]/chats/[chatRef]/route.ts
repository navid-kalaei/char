import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { loadAdminChatTranscript } from "@/lib/chat/admin-chat-list";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; chatRef: string }> };

/** ONE of the account's chats, read-only, when the admin viewer opens it —
 *  its messages (with swipes) and model timeline. 404 for an unknown account
 *  or a chat that is not that account's. Each read is audit-logged. */
export const GET = withAdmin(async (_req, ctx: Ctx, adminId) => {
  const { id, chatRef } = await ctx.params;
  const targetId = await resolveUserRef(decodeURIComponent(id));
  if (!targetId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  const transcript = await loadAdminChatTranscript(adminId, targetId, decodeURIComponent(chatRef));
  if (!transcript) return NextResponse.json({ error: "Chat not found." }, { status: 404 });
  return NextResponse.json(transcript, { headers: { "Cache-Control": "no-store, private" } });
});
