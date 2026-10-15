// The signed-in user's achievements (docs/features/celebrations.md
// §Achievements). Identity only from withUser; the read is scoped by that
// userId in lib/achievements/unlock.ts. The client celebrates the rows whose
// `seenAt` is null, then POSTs ./seen.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { listAchievements } from "@/lib/achievements/unlock";
import type { AchievementsResponseSchema } from "@/lib/achievements/keys";
import type { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, _ctx, userId) => {
  const body: z.infer<typeof AchievementsResponseSchema> = { achievements: await listAchievements(userId) };
  return NextResponse.json(body);
});
