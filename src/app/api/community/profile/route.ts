import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { reportError } from "@/lib/report-error";
import { updateDisplayName } from "@/lib/community/profiles";
import { DisplayNameSchema } from "@/lib/community/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Own-profile edits. Today: the display name (`user.name` — §2 adds no column;
 * the handle is permanent and has NO write path here or anywhere else). Bio
 * fields deliberately absent until slice 3 ships them WITH the report plumbing.
 *
 * Identity is the session's (`withUser`); the body names no user. No rate
 * limit / emailVerified gate: §9's list covers the ranking-currency mutations
 * (publish/comment/react/fork/report) — a self-rename feeds nothing rankable,
 * and the zod cap bounds it.
 */

// Typed loose (`unknown`) so the rejection carries DisplayNameSchema's own
// single-sourced sentence instead of zod's "displayName: …" prefixing.
const BodySchema = z.object({ displayName: z.unknown() });

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const name = DisplayNameSchema.safeParse(parsed.data.displayName);
  if (!name.success) {
    return NextResponse.json(
      { error: name.error.issues[0]?.message ?? "Invalid display name." },
      { status: 400 }
    );
  }

  try {
    await updateDisplayName(userId, name.data);
  } catch (err) {
    reportError("community.profile.rename", err, { userId });
    return NextResponse.json({ error: "Couldn't save your name. Try again." }, { status: 500 });
  }

  const res = NextResponse.json({ name: name.data });
  // Same gotcha as the handle claim: Better Auth's cookie cache (5 min) still
  // holds the old name, which AppNav renders from session.user.name — expire the
  // cached-session cookie so the next getSession() reads through to the DB.
  const { authCookies } = await auth.$context;
  res.cookies.set(authCookies.sessionData.name, "", {
    path: authCookies.sessionData.attributes.path,
    maxAge: 0,
  });
  return res;
});
