import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, privacyPass } from "@/db/index";
import { auth } from "@/lib/auth/auth";
import { withAdmin } from "@/lib/auth/current-user";
import { preserveSessionsIfHeld } from "@/lib/community/legal-hold";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { readJsonBody } from "@/lib/validation";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PostSchema = z.object({
  // disable/enable are legacy aliases (still sent by risk-review) for ban/unban.
  action: z.enum(["ban", "unban", "revoke", "disable", "enable"]),
  /** The target account by its ADMIN-surface ref (`user.short_id`, §10 A2) —
   *  the same id `/admin/users/[id]` shows. Resolved to the Better Auth uuid
   *  below, because Better Auth is the sole authority for identity and its API
   *  knows nothing about our short ids. */
  userRef: z.string().min(1),
  reason: z.string().max(500).optional(),
  expiresInDays: z.number().positive().finite().optional(), // omit = permanent
});

/**
 * Admin user management. Better Auth is the SOLE authority for identity, role
 * and ban state — there is no second account system to keep in sync. Banning
 * sets the ban flag/reason/expiry and revokes the user's live sessions (a ban
 * alone only blocks new logins). The user's data is retained either way.
 */

// GET — list all users (for the admin table / client refresh).
export const GET = withAdmin(async (_req, _ctx, _userId) => {
  const result = await auth.api.listUsers({
    query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
    headers: await headers(),
  });
  return NextResponse.json(result);
});

const MAX_REASON_LEN = 500;

// POST — { action, userRef, reason?, expiresInDays? }
//   ban   (alias: disable) — ban + revoke live sessions so the ban bites now.
//                            Optional `reason` and `expiresInDays` (omit = permanent).
//   unban (alias: enable)  — lift the ban so the user can sign in again.
//   revoke                 — force-logout only; no ban (kills a lingering/stolen session).
export const POST = withAdmin(async (req, _ctx, _userId) => {
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { userRef, reason, expiresInDays } = parsed.data;
  const userId = await resolveUserRef(userRef);
  if (!userId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  // Map the legacy disable/enable labels onto ban/unban.
  const action =
    parsed.data.action === "disable"
      ? "ban"
      : parsed.data.action === "enable"
        ? "unban"
        : parsed.data.action;

  // An admin can't ban or force-logout themselves out of the panel.
  const session = await auth.api.getSession({ headers: await headers() });
  if ((action === "ban" || action === "revoke") && session?.user?.id === userId) {
    return NextResponse.json({ error: "You can't do that to your own account." }, { status: 400 });
  }

  // expiresInDays → seconds for Better Auth's banExpiresIn (schema guarantees a
  // positive finite number when present); omit = permanent.
  const banExpiresIn =
    expiresInDays != null ? Math.round(expiresInDays * 24 * 60 * 60) : undefined;
  const banReason = typeof reason === "string" ? reason.trim().slice(0, MAX_REASON_LEN) || undefined : undefined;

  try {
    if (action === "ban" || action === "revoke") {
      // L1: both delete every session — the only IP records — so a held
      // account's sessions are copied into its hold first.
      await preserveSessionsIfHeld(userId, `${action}:${session?.user?.id ?? "admin"}`);
    }
    if (action === "ban") {
      await auth.api.banUser({ body: { userId, banReason, banExpiresIn }, headers: await headers() });
      // A banned account is never auto-renewed — and an UNBAN must not find the
      // pass still due (the same stop the removal.ts ban door makes).
      await db.update(privacyPass).set({ autoRenew: false }).where(eq(privacyPass.userId, userId));
      // Ban only blocks new logins; kill existing sessions so it takes effect now.
      await auth.api.revokeUserSessions({ body: { userId }, headers: await headers() });
    } else if (action === "unban") {
      await auth.api.unbanUser({ body: { userId }, headers: await headers() });
    } else {
      // revoke — force-logout without changing ban state.
      await auth.api.revokeUserSessions({ body: { userId }, headers: await headers() });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Action failed. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
});
