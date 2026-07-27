// GET /api/images — the viewer's OWN generated images (community slice 2c).
// Powers the character library strip and the inline modal's pick-from-existing
// grid. Identity comes from the session only; `lib/images/library.ts` scopes
// every row by it, so an unowned subject id yields an empty list rather than
// another user's images.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { listUserImages, type ImageScope } from "@/lib/images/library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Exactly one scope, mirroring POST /api/images/generate's subject rule. `all` is
// the profile-avatar picker's scope (§10.2 — pick from any subject) and must be
// asked for explicitly, so a caller can't get the full set by omitting a filter.
const QuerySchema = z
  .object({
    characterLineageId: z.string().min(1).max(200).optional(),
    personaId: z.string().min(1).max(200).optional(),
    scope: z.literal("all").optional(),
  })
  .refine(
    (q) =>
      (q.characterLineageId ? 1 : 0) + (q.personaId ? 1 : 0) + (q.scope ? 1 : 0) === 1,
    "exactly one of characterLineageId, personaId or scope=all is required",
  );

export const GET = withUser(async (req, _ctx, userId) => {
  const sp = new URL(req.url).searchParams;
  const parsed = QuerySchema.safeParse({
    characterLineageId: sp.get("characterLineageId") ?? undefined,
    personaId: sp.get("personaId") ?? undefined,
    scope: sp.get("scope") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid query" },
      { status: 400 },
    );
  }

  const q = parsed.data;
  const scope: ImageScope = q.characterLineageId
    ? { kind: "character", characterLineageId: q.characterLineageId }
    : q.personaId
      ? { kind: "persona", personaId: q.personaId }
      : { kind: "all" };

  return NextResponse.json({ images: await listUserImages(userId, scope) });
});
