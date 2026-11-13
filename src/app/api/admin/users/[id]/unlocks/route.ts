import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import type { AdminUserUnlocks } from "@/lib/community/character-pricing";
import { listUserUnlocks } from "@/lib/community/character-unlocks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET — one user's paid-character unlocks, newest first (the admin billing
// page). The target is the `[id]` path segment, as on the billing route beside it.
export const GET = withAdmin(async (_req, ctx: Ctx) => {
  const userId = await resolveUserRef(decodeURIComponent((await ctx.params).id));
  if (!userId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  return NextResponse.json({ unlocks: await listUserUnlocks(userId) } satisfies AdminUserUnlocks);
});
