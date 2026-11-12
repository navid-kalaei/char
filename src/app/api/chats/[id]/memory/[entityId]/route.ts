import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  deleteEntity,
  editEntity,
  resolveEntityRef,
  setPinned,
  MemoryError,
  type MemoryEntity,
} from "@/lib/memory/chat-memory-entities";
import { resolveChatRef } from "@/lib/chat/chats";
import { CreateSchema } from "../route";
import { privateChatResponse, isPrivateChat } from "@/lib/chat/private-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string; entityId: string }>;
}

// Per-entity edit / pin / forget. Ownership is enforced inside the lib (the
// entity must belong to a chat the caller owns); a foreign id 404s.

// The create shape, every field optional (a PATCH edits a subset), plus `pinned` —
// pin/unpin is PATCH-only, so it isn't part of CreateSchema.
const PatchSchema = CreateSchema.partial().extend({ pinned: z.boolean().optional() });

export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const { id: rawChat, entityId: rawId } = await params;
  const chat = await resolveChatRef(userId, decodeURIComponent(rawChat));
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(chat)) return privateChatResponse("Memory");
  const chatId = chat.id;
  const entityId = await resolveEntityRef(userId, chatId, decodeURIComponent(rawId));
  if (!entityId) return NextResponse.json({ error: "Not found" }, { status: 404 });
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
  const { id: rawChat, entityId: rawId } = await params;
  const chat = await resolveChatRef(userId, decodeURIComponent(rawChat));
  if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(chat)) return privateChatResponse("Memory");
  const chatId = chat.id;
  const entityId = await resolveEntityRef(userId, chatId, decodeURIComponent(rawId));
  if (!entityId) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    await deleteEntity(userId, chatId, entityId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
