import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { getBlob } from "@/lib/images/blobs";
import { findOwnedImage } from "@/lib/images/provenance";
import { reportError } from "@/lib/report-error";

/**
 * Generated-image serving — THE authorization choke point for image bytes
 * (community architecture §3.3). Deliberately NOT wrapped in `withUser`: it is a
 * `src/proxy.ts` public path so logged-out visitors and OG scrapers can reach it,
 * and it authorizes PER IMAGE instead.
 *
 * Slice 2a (no publishing exists yet): the owner sees their own non-refused
 * images; every other case — unknown hash, foreign user, logged-out, stored
 * minor, refused verdict, missing bytes — is the SAME 404, so the route leaks
 * nothing about which hashes exist. Slice 5 adds the public branch (published and
 * not tombstoned/hidden → `public, max-age=86400`, the bounded ~24 h TTL); the
 * removal cascade purges the edge (`src/lib/images/purge.ts`) and that TTL is the
 * backstop.
 *
 * Guessing is not an attack surface: the key is a 256-bit content hash, and
 * knowing it still isn't authorization — the `generated_image` row is.
 */

const notFound = () => new NextResponse("not found", { status: 404 });

export async function GET(_req: Request, props: { params: Promise<{ hash: string }> }) {
  const { hash } = await props.params;

  const session = await getSession();
  const user = session?.user;
  // The 18+ platform invariant holds here too: a stored-minor session is treated
  // as no viewer (the page gates redirect them, but a live session can hit this
  // URL directly).
  if (!user || isMinor(user)) return notFound();

  const image = await findOwnedImage(user.id, hash);
  if (!image) return notFound();

  const bytes = await getBlob(image.hash);
  if (!bytes) {
    // Row without bytes = a real inconsistency (a failed put, a purge that
    // outran its row). Surface it; the viewer still just gets a 404.
    reportError("images.serve", new Error("generated_image row has no stored object"), {
      imageId: image.id,
    });
    return notFound();
  }

  // Copied into a plain Uint8Array because `BodyInit` wants an ArrayBuffer-backed
  // view and the one from fs/S3 isn't typed as one (same idiom as fetchAvatar).
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      // Always a PNG — force the type and forbid sniffing, so bytes that somehow
      // weren't an image could still never execute in the browser.
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // PRIVATE: the browser may cache it, no shared cache (Cloudflare included)
      // may. `Vary: Cookie` is belt-and-braces for any intermediary that ignores
      // `private`. The hour is the bounded TTL — a removal purges, and this caps
      // how long a stale copy can survive anywhere.
      "Cache-Control": "private, max-age=3600",
      Vary: "Cookie",
    },
  });
}
