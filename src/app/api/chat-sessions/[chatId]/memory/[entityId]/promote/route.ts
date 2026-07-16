import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { promoteEntity, MemoryError } from "@/lib/memory/chat-memory-entities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ chatId: string; entityId: string }>;
}

// Promote a matured `character` entity UP into a real, reusable character card
// via the existing create pipeline (one-directional; the entity stays in the
// chat and records promotedTo). Ownership enforced inside the lib.
export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { chatId: rawChat, entityId: rawId } = await params;
  try {
    const { lineageId, entity } = await promoteEntity(
      userId,
      decodeURIComponent(rawChat),
      decodeURIComponent(rawId)
    );
    return NextResponse.json({ lineageId, entity });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
