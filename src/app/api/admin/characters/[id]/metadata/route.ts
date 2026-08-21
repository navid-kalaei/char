import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { editCharacterTags } from "@/lib/characters/public-library";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MetaSchema = z.object({ tags: z.array(z.string()) });

/**
 * Admin-only character metadata edit. Currently scoped to tags (which is how
 * NSFW is marked — the reserved `nsfw` tag). `[id]` is the character's humane
 * SHORT ref (§10 A2); the SOURCE account is always the calling admin's own
 * (session-derived) — a userId is never accepted from request input, preserving
 * the isolation invariant (see current-user.ts). `resolveLineageRef` is
 * userId-scoped, so a ref that isn't the admin's own is the same 404 as an
 * unknown one (A10). editCharacterTags also syncs the published Discover copy
 * when one exists (see public-library.ts).
 */
export const PATCH = withAdmin(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const parsed = await readJsonBody(req, MetaSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const tags = parsed.data.tags;
  const resolved = await resolveLineageRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  try {
    const result = await editCharacterTags(userId, resolved.id, tags);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ ok: true, tags: result.tags });
  } catch (err) {
    const message = publicErrorMessage(err, "Could not update tags. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
