import { NextResponse } from "next/server";
import { fetchPublicAvatar } from "@/lib/characters/public-library";

// Public character avatars: served for cards that are LIVE in the Discover catalog,
// with NO auth — logged-out visitors must see the public grid's portraits. The id
// is the content-addressed cardId; fetchPublicAvatar gates on the card being
// published (catalog, not request-derived), so this can't read a private library.
export async function GET(_req: Request, props: { params: Promise<{ cardId: string }> }) {
  const params = await props.params;
  const upstream = await fetchPublicAvatar(decodeURIComponent(params.cardId));
  if (!upstream) return new NextResponse("not found", { status: 404 });
  return new NextResponse(upstream.body, {
    headers: {
      // Always a PNG — force the type and forbid sniffing (see /api/avatars).
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
