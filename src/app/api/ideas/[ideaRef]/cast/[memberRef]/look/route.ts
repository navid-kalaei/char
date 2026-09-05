// PATCH /api/ideas/[ideaRef]/cast/[memberRef]/look — edit the
// portrait look line. Editable while the first render is queued and any time
// after (wireframe §04: "picking an avatar and editing the look line stay
// live"), deliberately NOT blocked by the build's exclusive write.
//
// DESIGN-DEVIATION: §04 says edits apply to the NEXT batch; a runner reads the
// look when it leases, so an edit that lands in the seconds between the tap and
// the lease (or before a rate-limit reschedule finishes the batch) reaches the
// in-flight one. Snapshotting the line onto the batch row would cost a column
// and a migration to make a user's own just-typed edit apply slightly later.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { updateBuildLook } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string; memberRef: string }>;
}

/** Same ceiling as the description stage's `look` output — one shared bound
 *  would be nice, but the stage schema's field carries min(1) the edit box
 *  must not (clearing while queued is legitimate); the 300 is the DB-safety
 *  ceiling both agree on (creator-schema.ts). */
const bodySchema = z.object({ look: z.string().trim().max(300) });

export const PATCH = withUser(async (req, { params }: Ctx, userId) => {
  const { ideaRef, memberRef } = await params;
  const parsed = await readJsonBody(req, bodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });
  // A pinned visual identity is the ONE source every image renders from; a
  // free-text edit here would be silently ignored by the renderer, so refuse it
  // honestly. The Studio explores other looks (session-scoped), never edits.
  if (member.visual) {
    return NextResponse.json(
      { error: "This character's look is pinned — explore other looks in the Studio.", code: "visual_pinned" },
      { status: 409 },
    );
  }
  const ok = await updateBuildLook(userId, member.id, parsed.data.look);
  if (!ok) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });
  return NextResponse.json({ ok: true });
});
