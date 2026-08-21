// The viewer's images OF one persona — the persona twin of
// `/api/characters/[id]/images` (§10 A4 / S9). It replaces
// `GET /api/images?personaId=`.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { listUserImages } from "@/lib/images/library";
import { resolvePersonaRef } from "@/lib/personas/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `[id]` is the persona's humane SHORT ref (§10 A2), resolved userId-scoped. */
export const GET = withUser(
  async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
    const resolved = await resolvePersonaRef(userId, decodeURIComponent((await params).id));
    if (!resolved) return NextResponse.json({ error: "Persona not found." }, { status: 404 });
    const images = await listUserImages(userId, { kind: "persona", personaId: resolved.id });
    return NextResponse.json({ images });
  },
);
