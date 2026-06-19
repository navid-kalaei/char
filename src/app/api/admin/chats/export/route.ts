import { NextResponse } from "next/server";
import { requireAdminApi, getSession } from "@/lib/auth/current-user";
import { pgPool } from "@/lib/auth/db";
import { buildUserChatExport, exportFilename, type ExportedUser } from "@/lib/chat-export";
import { publicErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only export of a single user's complete chat history as a JSON
 * download. Security is the whole point of this route:
 *
 *   1. requireAdminApi gates it — a non-admin gets 403 and never reaches the
 *      read. This is the ONLY route where the chat-read target userId comes off
 *      the request (the `?user=` param) rather than the session, mirroring the
 *      already-blessed /api/admin/usage pattern. Normal users have no export
 *      path at all: their own chats are reachable only through their session,
 *      and another user's chats are reachable through nothing.
 *   2. The target id is validated against the user table (404 on unknown) so it
 *      can't be used to probe the filesystem; user-paths also rejects any id
 *      that isn't [A-Za-z0-9_-]+ as defence-in-depth against traversal.
 *   3. Every privileged export is audit-logged with the acting admin's id.
 */
export async function GET(req: Request) {
  const denied = await requireAdminApi();
  if (denied) return denied;

  const url = new URL(req.url);
  const targetId = url.searchParams.get("user")?.trim();
  if (!targetId) {
    return NextResponse.json({ error: "Missing required `user` parameter." }, { status: 400 });
  }

  // The acting admin (for the audit trail embedded in the export + server log).
  const session = await getSession();
  const admin: ExportedUser = {
    id: session!.user.id,
    email: session!.user.email ?? null,
    name: session!.user.name ?? null,
  };

  // Resolve the target against the identity store. A 404 here means we never
  // touch the filesystem with an unknown id.
  let target: ExportedUser;
  try {
    const { rows } = await pgPool.query<{ id: string; email: string | null; name: string | null }>(
      `SELECT "id", "email", "name" FROM "user" WHERE "id" = $1 LIMIT 1`,
      [targetId]
    );
    if (rows.length === 0) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    target = { id: rows[0].id, email: rows[0].email, name: rows[0].name };
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Failed to look up user.") },
      { status: 500 }
    );
  }

  try {
    const nowIso = new Date().toISOString();
    const doc = await buildUserChatExport(target, admin, nowIso);
    const filename = exportFilename(target, nowIso);

    console.info(
      `[admin] chat export — admin=${admin.id} target=${target.id} chats=${doc.chatCount}`
    );

    const body = JSON.stringify(doc, null, 2);
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        // This is sensitive cross-user data — never let a shared cache hold it.
        "Cache-Control": "no-store, private",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Export failed. Try again.") },
      { status: 500 }
    );
  }
}
