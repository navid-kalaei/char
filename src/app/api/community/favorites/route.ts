import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { FavoriteToggleSchema } from "@/lib/community/validators";
import { toggleFavorite } from "@/lib/community/favorites";
import { publicTargetExists } from "@/lib/community/targets";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Toggle one favorite (community §4, Epic G, slice 6a).
 *
 * The gate list is the reaction route's MINUS ONE, and the omission is
 * deliberate: **there is no `emailVerifiedGate` here** (§9 — "unverified
 * accounts can browse and favorite but cannot feed the ranking currency"). A
 * favorite feeds nothing: no count is exposed, no creator is notified, no
 * ranking moves. Gating it would only punish a reader for saving a bookmark.
 *
 * The rate limit stays, for the one thing that IS shared with reactions: row
 * growth. And `publicTargetExists` stays, so a fabricated id can't grow a row
 * that points at nothing.
 *
 * The response is `{ favorited }` and nothing else — see FavoriteStateSchema:
 * an API that never sends a total is an API nobody can build a public count on.
 */
const PER_MIN = numEnv(process.env.CHAR_FAVORITE_RATE_PER_MIN, 60);
const PER_DAY = numEnv(process.env.CHAR_FAVORITE_RATE_PER_DAY, 2000);

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, FavoriteToggleSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { targetKind, targetId } = parsed.data;

  const rate = await checkRateLimit({
    bucket: "favorite",
    subject: userId,
    perMin: PER_MIN,
    perDay: PER_DAY,
  });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Slow down a moment (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  if (!(await publicTargetExists(targetKind, targetId))) {
    return NextResponse.json(
      { error: "That content isn't available.", code: "not_found" },
      { status: 404 },
    );
  }

  try {
    return NextResponse.json(await toggleFavorite(userId, { kind: targetKind, id: targetId }));
  } catch (err) {
    reportError("community.favorite.toggle", err, { userId, targetKind });
    return NextResponse.json({ error: "Couldn't save that. Try again." }, { status: 500 });
  }
});
