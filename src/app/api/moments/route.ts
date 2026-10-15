// Everything the attention slot may show on this navigation
// (docs/features/celebrations.md §Server-owned moments): the signed-in user's
// achievement rows (the client celebrates the unseen ones, then POSTs
// /api/achievements/seen) and the asks the ONE server predicate says are
// pending. Identity only from withUser; every read is scoped by that userId.
// ONE request per pathname — this replaced the shell's /api/achievements poll.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { listAchievements } from "@/lib/achievements/unlock";
import { pendingMoments } from "@/lib/moments/store";
import type { MomentsResponse } from "@/lib/moments/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, _ctx, userId) => {
  const [achievements, asks] = await Promise.all([listAchievements(userId), pendingMoments(userId)]);
  const body: MomentsResponse = { achievements, asks: asks.map((key) => ({ key })) };
  return NextResponse.json(body);
});
