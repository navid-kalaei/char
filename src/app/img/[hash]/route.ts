import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { getBlobStream, MASTER_CONTENT_TYPE, TILE_CONTENT_TYPE, tileKey, VIEW_CONTENT_TYPE, viewKey } from "@/lib/images/blobs";
import { IMAGE_TILE_PARAM, IMAGE_VIEW_PARAM } from "@/lib/images/urls";
import { findOwnedImage } from "@/lib/images/provenance";
import { isPublicProfileAvatar } from "@/lib/community/profiles";
import { isPublishedImageHash } from "@/lib/community/published-images";
import { reportError } from "@/lib/report-error";

/**
 * Generated-image serving — THE authorization choke point for image bytes
 * (community architecture §3.3). Deliberately NOT wrapped in `withUser`: it is a
 * `src/proxy.ts` public path so logged-out visitors and OG scrapers can reach it,
 * and it authorizes PER IMAGE instead.
 *
 * Owner branch (slice 2a): the owner sees their own non-refused images; slice 3a
 * added the first PUBLIC branch — a hash that is some non-banned user's current
 * profile avatar (provenance re-verified per request) serves to anyone, which is
 * what puts profile avatars on logged-out `/u/[handle]` views. Every other case —
 * unknown hash, foreign user's private image, logged-out, stored minor, refused
 * verdict, missing bytes — is the SAME 404, so the route leaks nothing about
 * which hashes exist. Slice 5 extends the public branch to `published_image`
 * (tombstoned/hidden → back to 404); the removal cascade purges the edge
 * (`src/lib/images/purge.ts`) and the bounded ~24 h TTL is the backstop.
 *
 * Guessing is not an attack surface: the key is a 256-bit content hash, and
 * knowing it still isn't authorization — the `generated_image` row is.
 */

const notFound = () => new NextResponse("not found", { status: 404 });

/** Which WebP derivative (lib/images/derivatives.ts) a request asks for; null =
 *  the PNG master. Both flags set → the tile (no caller sends both; the rule is
 *  stated and tested so it can never be ambiguous). */
type Variant = "tile" | "view" | null;

export async function GET(req: Request, props: { params: Promise<{ hash: string }> }) {
  const { hash } = await props.params;
  // `?tile=1` / `?view=1` select a WebP derivative. A flag changes only WHICH
  // object is streamed — every authorization branch below is identical.
  const q = new URL(req.url).searchParams;
  const variant: Variant = q.get(IMAGE_TILE_PARAM) === "1" ? "tile" : q.get(IMAGE_VIEW_PARAM) === "1" ? "view" : null;

  const session = await getSession();
  const user = session?.user;
  // The 18+ platform invariant holds for PRIVATE serving: a stored-minor session
  // is treated as no viewer (the page gates redirect them, but a live session
  // can hit this URL directly). The public branch below is what a logged-out
  // visitor gets — same content either way.
  if (user && !isMinor(user)) {
    const image = await findOwnedImage(user.id, hash);
    if (image) return serve(image.hash, image.id, "private", variant);
  }

  // Public branch (slice 3a): a current, provenance-verified profile avatar is
  // public imagery — served to logged-out visitors and OG scrapers.
  if (await isPublicProfileAvatar(hash)) return serve(hash, null, "public", variant);

  // Slice 5c: a LIVE gallery publication (§3.3). Tombstoned → back to the same
  // 404, and the removal purges the edge (`purgeRemovedImages`) so the shared
  // cache below can't outlive the takedown by more than the bounded TTL.
  // Creator-hidden images still serve: a hide takes an image off ONE character
  // page, it does not unpublish it (decision 19).
  if (await isPublishedImageHash(hash)) return serve(hash, null, "public", variant);

  return notFound();
}

async function serve(hash: string, imageId: string | null, visibility: "private" | "public", variant: Variant) {
  // STREAMED, not buffered (§3.2): the route's memory stays ~constant per view
  // instead of holding the whole ~2 MiB blob for the response's lifetime —
  // views vastly outnumber generations. The 404 family is unchanged: a missing
  // object surfaces exactly like it did when getBlob returned null.
  // Derivative: the requested object when it exists, else the PNG — every image
  // delivered before that derivative existed has none, and a failed encode is
  // deliberately non-fatal. A derivative miss is the normal state, not an error.
  const derived = variant ? await getBlobStream(variant === "tile" ? tileKey(hash) : viewKey(hash)) : null;
  const blob = derived ?? (await getBlobStream(hash));
  if (!blob) {
    // Row without bytes = a real inconsistency (a failed put, a purge that
    // outran its row). Surface it; the viewer still just gets a 404.
    reportError("images.serve", new Error("generated_image row has no stored object"), {
      imageId,
    });
    return notFound();
  }

  return new NextResponse(blob.stream, {
    headers: {
      // Always an image type WE name, following the object actually served
      // (the tile, the view, or the master — all WebP since the 2026-10-27
      // in-place conversion) — force it and forbid sniffing, so bytes that
      // somehow weren't an image could still never execute in the browser.
      "Content-Type": derived ? (variant === "tile" ? TILE_CONTENT_TYPE : VIEW_CONTENT_TYPE) : MASTER_CONTENT_TYPE,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // A streamed body loses the automatic length; announce it when the store
      // knows it so clients keep progress bars and connection reuse.
      ...(blob.size != null ? { "Content-Length": String(blob.size) } : {}),
      ...(visibility === "private"
        ? {
            // PRIVATE: the browser may cache it, no shared cache (Cloudflare
            // included) may. `Vary: Cookie` is belt-and-braces for any
            // intermediary that ignores `private`. The hour is the bounded TTL —
            // a removal purges, and this caps how long a stale copy survives.
            "Cache-Control": "private, max-age=3600",
            Vary: "Cookie",
          }
        : {
            // PUBLIC: content-addressed (a re-pick changes the URL), so shared
            // caches are safe; the day is the bounded TTL for un-pick/ban.
            "Cache-Control": "public, max-age=86400",
          }),
    },
  });
}
