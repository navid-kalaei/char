// One live catalog entry, admin side. `[id]` is the CATALOG public id for BOTH
// verbs — the S2 fix: this segment used to mean a lineage id on DELETE and a
// catalog id on PATCH, so the same URL named two different things depending on
// the method.
//
// DELETE therefore changes meaning (finding F6): unpublish is addressed by what
// is public, not by "the copy in my own library". That is not new authority —
// moderation-remove (removal.ts) already lets an admin take down anyone's
// content — it just makes the address honest, and it is what lets an admin
// unpublish something they did not publish themselves.

import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { archivePublishedByPublicId, setCatalogFeatured } from "@/lib/characters/published-catalog";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FeatureSchema = z.object({ featured: z.boolean() });

type Ctx = { params: Promise<{ id: string }> };

/**
 * PATCH — feature (or un-feature) a live catalog entry on Discover: decision
 * 10's *Featured* editorial layer, and what the "Staff picks" chip + the daily
 * spotlight read. Curation is over the PUBLIC catalog, so an admin can feature a
 * character they didn't publish — the whole point now that anyone can publish.
 */
export const PATCH = withAdmin(async (req, ctx: Ctx) => {
  const parsed = await readJsonBody(req, FeatureSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const publicId = decodeURIComponent((await ctx.params).id);
  const ok = await setCatalogFeatured(publicId, parsed.data.featured);
  if (!ok) {
    return NextResponse.json({ error: "That character isn't live on Discover." }, { status: 404 });
  }
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  return NextResponse.json({ ok: true, featured: parsed.data.featured });
});

// DELETE — unpublish: archive the public copy (reversible; mapping kept).
export const DELETE = withAdmin(async (_req, ctx: Ctx) => {
  const publicId = decodeURIComponent((await ctx.params).id);
  try {
    if (!(await archivePublishedByPublicId(publicId))) {
      return NextResponse.json({ error: "This character is not published." }, { status: 404 });
    }
    revalidateTag(PUBLIC_LIBRARY_TAG, "max");
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Unpublish failed. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
