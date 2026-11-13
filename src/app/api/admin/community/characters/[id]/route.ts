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
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  archivePublishedByPublicId,
  getCatalogPriceRow,
  setCatalogFeatured,
} from "@/lib/characters/published-catalog";
import { CatalogPatchSchema, type CatalogPriceState } from "@/lib/community/character-pricing";
import { setCharacterPrice, unlockStats } from "@/lib/community/character-unlocks";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const NOT_LIVE = "That character isn't live on Discover.";

/** GET — what the "Price & sale" dialog shows: the price columns and the sales
 *  so far. */
export const GET = withAdmin(async (_req, ctx: Ctx) => {
  const publicId = decodeURIComponent((await ctx.params).id);
  const row = await getCatalogPriceRow(publicId);
  if (!row) return NextResponse.json({ error: NOT_LIVE }, { status: 404 });
  const stats = await unlockStats(publicId);
  return NextResponse.json({
    ...row,
    unlockCount: stats.count,
    revenueMicro: stats.revenueMicro,
  } satisfies CatalogPriceState);
});

/**
 * PATCH — curate a live catalog entry. `featured`: decision 10's *Featured*
 * editorial layer (the "Staff picks" chip + the daily spotlight). `priceMicro`
 * / `sale`: the list price and a timed discount, through the ONE price writer
 * (`setCharacterPrice`, which owns every rule). Curation is over the PUBLIC
 * catalog, so an admin can feature a character they didn't publish; a price on
 * someone else's character is still subject to the writer's rules.
 */
export const PATCH = withAdmin(async (req, ctx: Ctx, adminUserId) => {
  const parsed = await readJsonBody(req, CatalogPatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const publicId = decodeURIComponent((await ctx.params).id);
  const { featured, priceMicro, sale } = parsed.data;

  // Price first: it is the half that can be refused, and a refusal must not
  // leave the other half applied.
  let price;
  if (priceMicro !== undefined || sale !== undefined) {
    const result = await setCharacterPrice(publicId, adminUserId, { priceMicro, sale });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, code: result.code },
        { status: result.code === "not_found" ? 404 : 422 },
      );
    }
    price = result.price;
  }
  if (featured !== undefined && !(await setCatalogFeatured(publicId, featured))) {
    return NextResponse.json({ error: NOT_LIVE }, { status: 404 });
  }
  // `{ expire: 0 }` when a price moved: "max" is stale-while-revalidate, and a
  // stale price is a wrong price.
  revalidateTag(PUBLIC_LIBRARY_TAG, price ? { expire: 0 } : "max");
  return NextResponse.json({ ok: true, ...(featured === undefined ? {} : { featured }), ...(price ? { price } : {}) });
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
