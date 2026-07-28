import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  setImageHidden,
  tombstoneOwnPublishedImage,
} from "@/lib/community/published-images";
import { ImageHideSchema } from "@/lib/community/validators";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A4 creator curation (decision 19): hide/show one image on the character page.
 * Scoped INSIDE the helper to the CHARACTER's creator — not the publisher, not
 * an admin — and a caller who isn't gets the same 404 as an unknown id.
 *
 * Deliberately not behind `emailVerifiedGate`: this is curation of your own
 * page, it publishes nothing, and it is reversible.
 */
export const PATCH = withUser(
  async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
    const { id } = await params;
    const parsed = await readJsonBody(req, ImageHideSchema);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

    try {
      const ok = await setImageHidden(userId, decodeURIComponent(id), parsed.data.hidden);
      if (!ok) {
        return NextResponse.json({ error: "Image not found.", code: "not_found" }, { status: 404 });
      }
    } catch (err) {
      reportError("community.image.hide", err, { userId });
      return NextResponse.json({ error: "Could not update the image." }, { status: 500 });
    }
    return NextResponse.json({ ok: true, hidden: parsed.data.hidden });
  },
);

/**
 * §10.3 delete → tombstone, publisher-scoped. No email-verification gate:
 * removing your own public content must never be blocked behind verification
 * (the same call the comment DELETE makes). The helper purges the CDN and drops
 * the R2 object iff nothing else references it.
 */
export const DELETE = withUser(
  async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
    const { id } = await params;
    try {
      const removed = await tombstoneOwnPublishedImage(userId, decodeURIComponent(id));
      if (!removed) {
        return NextResponse.json({ error: "Image not found.", code: "not_found" }, { status: 404 });
      }
    } catch (err) {
      reportError("community.image.remove", err, { userId });
      return NextResponse.json({ error: "Could not remove the image." }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  },
);
