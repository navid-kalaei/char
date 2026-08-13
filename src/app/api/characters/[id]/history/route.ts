import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import { listCharacterHistory, revertCharacter, setVersionLabel } from "@/lib/characters/characters";
import { buildHasExclusiveWrite } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** The character's quiet edit history (newest-first). [id] = lineageId. */
export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const lineageId = decodeURIComponent((await params).id);
  const entries = await listCharacterHistory(userId, lineageId);
  return NextResponse.json({ entries });
});

/** Revert to an earlier snapshot. Body: { cardId }. Linear + append-only —
 *  nothing is destroyed, and existing chats stay pinned (applies to new chats). */
export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const lineageId = decodeURIComponent((await params).id);
  const parsed = await readJsonBody(req, z.object({ cardId: z.string().min(1) }));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  // Creator v2 §03: no pointer moves while the build pipeline owns the card.
  if (await buildHasExclusiveWrite(userId, lineageId)) {
    return NextResponse.json(
      { error: "This character is still being built.", code: "build_in_progress" },
      { status: 409 },
    );
  }
  try {
    const result = await revertCharacter(userId, lineageId, parsed.data.cardId);
    return NextResponse.json(result);
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to revert. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});

/** Rename a version: set (or clear, when blank) its label. Body: { cardId, label }. */
export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const lineageId = decodeURIComponent((await params).id);
  const parsed = await readJsonBody(
    req,
    z.object({ cardId: z.string().min(1), label: z.string().max(80) })
  );
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    await setVersionLabel(userId, lineageId, parsed.data.cardId, parsed.data.label);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to rename this version. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});
