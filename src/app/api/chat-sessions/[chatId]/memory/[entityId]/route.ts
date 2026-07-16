import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  deleteEntity,
  editEntity,
  setPinned,
  MemoryError,
  type MemoryEntity,
} from "@/lib/memory/chat-memory-entities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ chatId: string; entityId: string }>;
}

// Per-entity edit / pin / forget. Ownership is enforced inside the lib (the
// entity must belong to a chat the caller owns); a foreign id 404s.

const PatchSchema = z.object({
  pinned: z.boolean().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  type: z.enum(["character", "location", "fact"]).optional(),
  description: z.string().max(4000).optional(),
  state: z.string().max(2000).optional(),
  aliases: z.array(z.string().max(200)).max(20).optional(),
});

export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const { chatId: rawChat, entityId: rawId } = await params;
  const chatId = decodeURIComponent(rawChat);
  const entityId = decodeURIComponent(rawId);
  const parsed = await readJsonBody(req, PatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { pinned, ...edits } = parsed.data;
  try {
    let entity: MemoryEntity | null = null;
    if (typeof pinned === "boolean") entity = await setPinned(userId, chatId, entityId, pinned);
    if (Object.keys(edits).length > 0) entity = await editEntity(userId, chatId, entityId, edits);
    if (!entity) return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    return NextResponse.json({ entity });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});

export const DELETE = withUser(async (_req, { params }: Ctx, userId) => {
  const { chatId: rawChat, entityId: rawId } = await params;
  try {
    await deleteEntity(userId, decodeURIComponent(rawChat), decodeURIComponent(rawId));
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
