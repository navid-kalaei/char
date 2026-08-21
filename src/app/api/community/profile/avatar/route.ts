import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { setProfileAvatar } from "@/lib/community/profiles";
import { type ProfileAvatarSet } from "@/lib/community/validators";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Pick (or clear) the caller's public profile avatar — §10.2 pick-only: the
 * body names one of the caller's OWN generated images, no upload path exists.
 * No emailVerified/rate gate: §9 covers ranking-currency mutations; an avatar
 * pick feeds nothing rankable (same posture as the display-name edit).
 */
/** The picked image, by its humane SHORT ref (§10 A2) — the same id the
 *  picker's listing hands out. `null` clears the profile avatar. */
const BodySchema = z.object({ imageRef: z.string().min(1).max(200).nullable() });

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  try {
    const result = await setProfileAvatar(userId, parsed.data.imageRef);
    if (!result.ok) {
      // Foreign, unknown, refused — the same miss (isolation rule 6).
      return NextResponse.json({ error: "Image not found." }, { status: 404 });
    }
    return NextResponse.json({ avatarUrl: result.avatarUrl } satisfies ProfileAvatarSet);
  } catch (err) {
    reportError("community.profile.avatar", err, { userId });
    return NextResponse.json({ error: "Couldn't update your avatar. Try again." }, { status: 500 });
  }
});
