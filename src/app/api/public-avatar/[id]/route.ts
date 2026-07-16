import { NextResponse } from "next/server";
import { fetchPublicAvatar } from "@/lib/characters/public-library";

// Public character avatars: served from the shared public-library account, with
// NO auth — logged-out visitors must see the public grid's portraits. The id is
// validated and the source is the fixed PUBLIC_LIBRARY_USER_ID account (never
// request-derived), so this can't be used to read another user's library.
export async function GET(_req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const upstream = await fetchPublicAvatar(decodeURIComponent(params.id));
  if (!upstream) return new NextResponse("not found", { status: 404 });
  return new NextResponse(upstream.body, {
    headers: {
      // Always a PNG — force the type and forbid sniffing (see /api/avatar).
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
