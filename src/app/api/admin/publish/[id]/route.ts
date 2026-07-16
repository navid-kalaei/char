import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { publishCharacter, unpublishCharacter } from "@/lib/characters/public-library";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only publish/unpublish of a character to the public Discover library.
 * The card id comes from the path; the SOURCE account is always the calling
 * admin's own (session-derived) — a userId is never accepted from request
 * input, preserving the isolation invariant (see current-user.ts). The target
 * is the env-pinned library account (see public-library.ts).
 */

// POST — publish (or republish/update) card [id] from the admin's library.
export const POST = withAdmin(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  try {
    const result = await publishCharacter(userId, (await params).id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ ok: true, publicId: result.publicId });
  } catch (err) {
    const message = publicErrorMessage(err, "Publish failed. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});

// DELETE — unpublish: archive the public copy (reversible; mapping kept).
export const DELETE = withAdmin(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  try {
    const result = await unpublishCharacter(userId, (await params).id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Unpublish failed. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
