import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { memoryView, MemoryError } from "@/lib/memory/chat-memory-entities";
import { runManualExtraction } from "@/lib/memory/memory-extract-on-demand";
import { resolveChatRef } from "@/lib/chat/chats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

// On-demand "Update memory now" (3.4) for a chat ([chatId]): force ONE extraction
// pass over the unprocessed window, bypassing the cadence gate and the circuit-
// breaker (the manual button is the escape hatch for a paused chat). Identity is
// the session's `userId` (withUser) — runManualExtraction re-resolves the chat +
// settings under it, so one user can never trigger a pass on another's chat. No
// request body (nothing to validate); returns the fresh memoryView so the drawer
// updates in a single round-trip. Runs off the reply critical path by being its
// own request.
export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chatId = resolved.id;
  const outcome = await runManualExtraction(userId, chatId);
  if (!outcome.ok) {
    if (outcome.reason === "not_found") {
      return NextResponse.json({ error: "Chat not found" }, { status: 404 });
    }
    // memoryEnabled is off — the tier is disabled, so there's nothing to update.
    return NextResponse.json(
      { error: "Memory is turned off for your account. Enable it in Settings → Character memory." },
      { status: 409 }
    );
  }
  try {
    return NextResponse.json(await memoryView(userId, chatId));
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
