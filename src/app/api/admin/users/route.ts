import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { publicErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PostSchema = z.object({
  action: z.string().optional(),
  userId: z.string().optional(),
  reason: z.string().optional(),
  expiresInDays: z.number().optional(),
});

/**
 * Admin user management. Better Auth is the authority for identity/role/ban;
 * disabling a user is mirrored to their SillyTavern account too (belt-and-
 * suspenders — a banned user can't get a char session anyway, but disabling ST
 * closes any direct path and frees nothing they can reach). ST mirroring is
 * best-effort: a user who never touched ST has no account to disable.
 */

// GET — list all users (for the admin table / client refresh).
export const GET = withAdmin(async (_req, _ctx, _userId) => {
  const result = await auth.api.listUsers({
    query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
    headers: headers(),
  });
  return NextResponse.json(result);
});

const MAX_REASON_LEN = 500;

// POST — { action, userId, reason?, expiresInDays? }
//   ban   (alias: disable) — ban + revoke live sessions so the ban bites now.
//                            Optional `reason` and `expiresInDays` (omit = permanent).
//   unban (alias: enable)  — lift the ban and re-enable the ST account.
//   revoke                 — force-logout only; no ban (kills a lingering/stolen session).
export const POST = withAdmin(async (req, _ctx, _userId) => {
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
  const { userId, reason, expiresInDays } = body;
  // Accept the legacy disable/enable labels (still sent by risk-review) as aliases.
  const action =
    body.action === "disable" ? "ban" : body.action === "enable" ? "unban" : body.action;
  if (!userId || (action !== "ban" && action !== "unban" && action !== "revoke")) {
    return NextResponse.json(
      { error: "Expected { action: 'ban'|'unban'|'revoke', userId }" },
      { status: 400 }
    );
  }

  // An admin can't ban or force-logout themselves out of the panel.
  const session = await auth.api.getSession({ headers: headers() });
  if ((action === "ban" || action === "revoke") && session?.user?.id === userId) {
    return NextResponse.json({ error: "You can't do that to your own account." }, { status: 400 });
  }

  // expiresInDays → seconds for Better Auth's banExpiresIn; reject junk, omit = permanent.
  let banExpiresIn: number | undefined;
  if (expiresInDays != null) {
    if (!Number.isFinite(expiresInDays) || expiresInDays <= 0) {
      return NextResponse.json({ error: "expiresInDays must be a positive number." }, { status: 400 });
    }
    banExpiresIn = Math.round(expiresInDays * 24 * 60 * 60);
  }
  const banReason = typeof reason === "string" ? reason.trim().slice(0, MAX_REASON_LEN) || undefined : undefined;

  try {
    if (action === "ban") {
      await auth.api.banUser({ body: { userId, banReason, banExpiresIn }, headers: headers() });
      // Ban only blocks new logins; kill existing sessions so it takes effect now.
      await auth.api.revokeUserSessions({ body: { userId }, headers: headers() });
    } else if (action === "unban") {
      await auth.api.unbanUser({ body: { userId }, headers: headers() });
    } else {
      // revoke — force-logout without changing ban state.
      await auth.api.revokeUserSessions({ body: { userId }, headers: headers() });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Action failed. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});
