// The signed-in user's active sessions (VT-118). Identity only from withUser;
// the read is scoped by that userId in lib/auth/sessions.ts. Revoking stays on
// Better Auth's fresh-gated endpoint.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { listActiveSessions } from "@/lib/auth/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, _ctx, userId) => {
  return NextResponse.json({ sessions: await listActiveSessions(userId) });
});
