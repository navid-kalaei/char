import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth/auth";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { reportError } from "@/lib/report-error";
import { updateBio, updateDisplayName } from "@/lib/community/profiles";
import { BioLinkSchema, BioSchema, DisplayNameSchema } from "@/lib/community/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Own-profile edits: the display name (`user.name` — §2 adds no column; the
 * handle is permanent and has NO write path here or anywhere else) and, since
 * slice 3b, the **bio** — which shipped in this slice rather than 1a precisely
 * because a public bio must never exist before it is reportable (§2).
 *
 * One endpoint, two edits, discriminated by which key the body carries: the
 * bio editor and the name editor are separate dialogs and must not clobber each
 * other's field, so an absent key means "leave it alone", never "clear it".
 *
 * Identity is the session's (`withUser`); the body names no user. No rate limit
 * / emailVerified gate: §9's list covers the ranking-currency mutations
 * (publish/comment/react/fork/report). The bio is not one — it is reportable
 * self-description, bounded by the zod caps below and visible only on the
 * author's own profile.
 */

// Typed loose (`unknown`) so rejections carry the schemas' own single-sourced
// sentences instead of zod's "displayName: …" path prefixing.
const BodySchema = z.object({
  displayName: z.unknown().optional(),
  bio: z.unknown().optional(),
  bioLink: z.unknown().optional(),
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  // ── Bio branch (both fields travel together — see updateBio) ──
  if (body.bio !== undefined || body.bioLink !== undefined) {
    const bio = BioSchema.safeParse(body.bio ?? "");
    if (!bio.success) {
      return NextResponse.json(
        { error: bio.error.issues[0]?.message ?? "Invalid bio." },
        { status: 400 }
      );
    }
    const link = BioLinkSchema.safeParse(body.bioLink ?? "");
    if (!link.success) {
      return NextResponse.json(
        { error: link.error.issues[0]?.message ?? "Invalid link." },
        { status: 400 }
      );
    }
    try {
      await updateBio(userId, { bio: bio.data, bioLink: link.data });
    } catch (err) {
      reportError("community.profile.bio", err, { userId });
      return NextResponse.json({ error: "Couldn't save your bio. Try again." }, { status: 500 });
    }
    // No cookie-cache expiry needed: unlike the name, the bio is not carried on
    // the session — the profile page reads it straight from the row.
    return NextResponse.json({ bio: bio.data, bioLink: link.data });
  }

  const name = DisplayNameSchema.safeParse(body.displayName);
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
