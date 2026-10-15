// Marks the signed-in user's achievements as celebrated. Identity only from
// withUser; zod gates the keys (an unknown key is a 400), and the UPDATE is
// scoped by userId so nobody can stamp another user's rows.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { AchievementsSeenBodySchema } from "@/lib/achievements/keys";
import { markAchievementsSeen } from "@/lib/achievements/unlock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, AchievementsSeenBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const seen = await markAchievementsSeen(userId, parsed.data.keys);
  return NextResponse.json({ ok: true, seen });
});
