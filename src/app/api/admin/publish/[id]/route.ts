import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { publishCharacter, unpublishCharacter } from "@/lib/characters/public-library";
import { setCatalogFeatured } from "@/lib/characters/published-catalog";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

const FeatureSchema = z.object({ featured: z.boolean() });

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
    // Same body as the user-facing door (`CharacterPublishedSchema`) so the one
    // publish flow can parse either answer — the admin bypass is a different
    // GATE, not a different result.
    return NextResponse.json({ publicId: result.publicId, seq: result.seq, url: result.url });
  } catch (err) {
    const message = publicErrorMessage(err, "Publish failed. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});

/**
 * PATCH — feature (or un-feature) a live catalog entry on Discover: decision
 * 10's *Featured* editorial layer, and what the "Staff picks" chip + the daily
 * spotlight now read. `[id]` here is the catalog PUBLIC id (unlike POST/DELETE,
 * which take the admin's own lineage id) — featuring is curation over the public
 * catalog, so an admin can feature a character they didn't publish, which is the
 * whole point now that anyone can publish.
 */
export const PATCH = withAdmin(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const parsed = await readJsonBody(req, FeatureSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const publicId = decodeURIComponent((await params).id);
  const ok = await setCatalogFeatured(publicId, parsed.data.featured);
  if (!ok) {
    return NextResponse.json({ error: "That character isn't live on Discover." }, { status: 404 });
  }
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return NextResponse.json({ ok: true, featured: parsed.data.featured });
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
