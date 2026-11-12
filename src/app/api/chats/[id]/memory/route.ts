import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveChatRef } from "@/lib/chat/chats";
import {
  createEntity,
  memoryView,
  MemoryError,
  ENTITY_TYPES,
} from "@/lib/memory/chat-memory-entities";
import { privateChatResponse, isPrivateChat } from "@/lib/chat/private-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

// The in-chat "Memory" surface for a chat ([chatId]) — the dynamic per-chat
// entity store (Cast / Places / Facts). Identity comes only from the session
// (`withUser`); every lib call resolves the chat under the caller's userId before
// any read/write, so one user can never reach another's memory (returns 404).

// Exported so the per-entity PATCH route derives its patch schema from it
// (`.partial()`) instead of re-typing the same field list.
export const CreateSchema = z.object({
  type: z.enum(ENTITY_TYPES),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4000).optional(),
  state: z.string().max(2000).optional(),
  aliases: z.array(z.string().max(200)).max(20).optional(),
});

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chatId = resolved.id;
  try {
    return NextResponse.json(await memoryView(userId, chatId));
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(resolved)) return privateChatResponse("Memory");
  const chatId = resolved.id;
  const parsed = await readJsonBody(req, CreateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const entity = await createEntity(userId, chatId, parsed.data);
    return NextResponse.json({ entity });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
