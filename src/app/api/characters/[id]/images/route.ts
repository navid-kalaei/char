// The viewer's images OF one character — a sub-collection under the parent that
// scopes it (§10 A4 / S9). It replaces `GET /api/images?characterLineageId=`,
// one of three competing query params that used to encode "which subject".

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { listUserImages } from "@/lib/images/library";
import { resolveLineageRef } from "@/lib/characters/character-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `[id]` is the character's humane SHORT ref (§10 A2). Resolution is
 *  userId-scoped, so a foreign ref answers exactly like an unknown one (A10) —
 *  and `listUserImages` scopes every row by the session user besides. */
export const GET = withUser(
  async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
    const resolved = await resolveLineageRef(userId, decodeURIComponent((await params).id));
    if (!resolved) return NextResponse.json({ error: "Character not found." }, { status: 404 });
    const images = await listUserImages(userId, {
      kind: "character",
      characterLineageId: resolved.id,
    });
    return NextResponse.json({ images });
  },
);
