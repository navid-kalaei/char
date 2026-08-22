import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { getCharacterById } from "@/lib/characters/characters";
import { resolveLineageRef } from "@/lib/characters/character-store";
import {
  characterLoreView,
  createLorebook,
  setLorebookLinksForCharacter,
  LorebookError,
} from "@/lib/lorebooks/lorebooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Character-side lorebook binding ([id] = lineageId). This is the inverse of the
 * lorebook-side character checkbox list — it lets the user attach/create lore
 * *from the character*, where the "this character should know this lore" mental
 * model actually lives (roadmap memory doc §7.0).
 *
 * Identity comes only from the session (`withUser`); the lineage is verified to
 * belong to the caller via `getCharacterById` before any link is written, and every
 * lorebook id is re-checked for ownership inside the lib layer. Per-user
 * isolation holds end-to-end.
 */

/** Book HUMANE REFS (§10 A2) — the same ids `characterLoreView` hands out. */
const SetLinksSchema = z.object({ lorebookRefs: z.array(z.string()).max(200) });
const CreateSchema = z.object({ name: z.string().trim().min(1).max(100) });

/** Resolve + ownership-gate the lineage, returning BOTH ids or null.
 *  `raw` is the humane SHORT ref (§10 A2); `resolveLineageRef` is `userId`-scoped,
 *  so a foreign ref is null here — the same answer an unknown one gets (A10).
 *  The uuid is what `characterLoreView` and the junction key on; the ref is what
 *  the lorebook create body takes. */
async function ownedLineage(
  userId: string,
  raw: string,
): Promise<{ id: string; ref: string } | null> {
  const resolved = await resolveLineageRef(userId, decodeURIComponent(raw));
  if (!resolved) return null;
  const character = await getCharacterById(userId, resolved.id);
  if (!character) return null;
  return { id: resolved.id, ref: resolved.shortId };
}

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const owned = await ownedLineage(userId, (await params).id);
  if (!owned) return NextResponse.json({ error: "Character not found" }, { status: 404 });
  const lineageId = owned.id;
  return NextResponse.json(await characterLoreView(userId, lineageId));
});

export const PUT = withUser(async (req, { params }: Ctx, userId) => {
  const owned = await ownedLineage(userId, (await params).id);
  if (!owned) return NextResponse.json({ error: "Character not found" }, { status: 404 });
  const lineageId = owned.id;
  const parsed = await readJsonBody(req, SetLinksSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    await setLorebookLinksForCharacter(userId, lineageId, parsed.data.lorebookRefs);
    return NextResponse.json(await characterLoreView(userId, lineageId));
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const owned = await ownedLineage(userId, (await params).id);
  if (!owned) return NextResponse.json({ error: "Character not found" }, { status: 404 });
  const lineageId = owned.id;
  const parsed = await readJsonBody(req, CreateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const book = await createLorebook(userId, {
      name: parsed.data.name,
      description: "",
      globallyEnabled: false,
      characterRefs: [owned.ref],
    });
    return NextResponse.json({ created: { ref: book.id, name: book.name }, ...(await characterLoreView(userId, lineageId)) });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
