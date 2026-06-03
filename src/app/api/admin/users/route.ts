import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireAdminApi } from "@/lib/auth/current-user";
import { stAdmin } from "@/lib/st";
import { stHandle } from "@/lib/auth/st-provision";
import { publicErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin user management. Better Auth is the authority for identity/role/ban;
 * disabling a user is mirrored to their SillyTavern account too (belt-and-
 * suspenders — a banned user can't get a loob session anyway, but disabling ST
 * closes any direct path and frees nothing they can reach). ST mirroring is
 * best-effort: a user who never touched ST has no account to disable.
 */

// GET — list all users (for the admin table / client refresh).
export async function GET() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const result = await auth.api.listUsers({
    query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
    headers: headers(),
  });
  return NextResponse.json(result);
}

// POST — { action: "disable" | "enable", userId }
export async function POST(req: Request) {
  const denied = await requireAdminApi();
  if (denied) return denied;

  let body: { action?: string; userId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { action, userId } = body;
  if (!userId || (action !== "disable" && action !== "enable")) {
    return NextResponse.json({ error: "Expected { action: 'disable'|'enable', userId }" }, { status: 400 });
  }

  try {
    if (action === "disable") {
      await auth.api.banUser({ body: { userId }, headers: headers() });
      await stAdmin()
        .postJson("/api/users/disable", { handle: stHandle(userId) })
        .catch((err) => console.warn("[admin] ST disable mirror failed", err));
    } else {
      await auth.api.unbanUser({ body: { userId }, headers: headers() });
      await stAdmin()
        .postJson("/api/users/enable", { handle: stHandle(userId) })
        .catch((err) => console.warn("[admin] ST enable mirror failed", err));
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Action failed. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
