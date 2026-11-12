import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  appendSceneSnapshot,
  readCurrentScene,
  MemoryError,
  SceneStateSchema,
  type SceneState,
} from "@/lib/memory/chat-memory-entities";
import {
  readChatById,
  resolveChatRef,
} from "@/lib/chat/chats";
import { privateChatResponse, isPrivateChat } from "@/lib/chat/private-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

// Manual scene-state override (roadmap P2) — the Memory drawer's Scene section
// edits, the per-cast present/absent chips, and the conversational "(scene: …)"
// verb all PATCH here. Identity comes only from the session (`withUser`); the
// lib resolves the chat under the caller's userId before any read/write, so a
// foreign chatId returns 404.
//
// Semantics: field-wise merge onto the current scene — an omitted field is
// preserved, an explicit "" (or empty array) clears it. The merged result is
// appended as a NEW user-origin snapshot at the current message count, so the
// override participates in the ordinary seq-keyed rollback like any snapshot.

// The stored scene contract with every field optional — a PATCH is a field-wise
// merge, so an omitted field means "keep prior". Derived from SceneStateSchema (one
// source for the field list AND the SCENE_CAPS-derived limits), never re-typed.
const ScenePatchSchema = SceneStateSchema.partial().extend({
  // `present` carries a `.default([])` in the stored contract, and `.partial()`
  // KEEPS that default — an omitted key would parse as `[]` and clear the prior
  // cast list instead of preserving it. Strip the default (the same capped array
  // schema, unwrapped) so omitted really means "keep prior".
  present: SceneStateSchema.shape.present.unwrap().optional(),
});

export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isPrivateChat(resolved)) return privateChatResponse("Memory");
  const chatId = resolved.id;
  const parsed = await readJsonBody(req, ScenePatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const chat = await readChatById(userId, chatId);
    if (!chat) return NextResponse.json({ error: "Chat not found" }, { status: 404 });
    const prior = (await readCurrentScene(userId, chatId))?.scene;
    const p = parsed.data;
    // Field-wise merge: omitted → keep prior; "" / [] → clear.
    const merged: SceneState = {
      location: p.location !== undefined ? p.location.trim() || undefined : prior?.location,
      time: p.time !== undefined ? p.time.trim() || undefined : prior?.time,
      inProgress: p.inProgress !== undefined ? p.inProgress.trim() || undefined : prior?.inProgress,
      present: p.present !== undefined ? p.present : (prior?.present ?? []),
      note: p.note !== undefined ? p.note.trim() || undefined : prior?.note,
    };
    const scene = await appendSceneSnapshot(userId, chatId, merged, chat.messages.length, "user");
    return NextResponse.json({ scene });
  } catch (err) {
    if (err instanceof MemoryError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
