import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { fetchAvatar } from "@/lib/characters";

export async function GET(
  _req: Request,
  { params }: { params: { id: string } }
) {
  try {
    await requireUserIdApi(); // gate to logged-in users; avatars are content-addressed
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const upstream = await fetchAvatar(decodeURIComponent(params.id));
  if (!upstream) return new NextResponse("not found", { status: 404 });
  return new NextResponse(upstream.body, {
    headers: {
      // Character avatars are always PNGs. Force the type (never echo the
      // upstream header) and forbid sniffing so a card that smuggled non-image
      // bytes past an older import could still never execute in the browser.
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // Cache for an hour; for the following day serve the stale copy instantly
      // while revalidating in the background, so a re-fetch never blocks paint.
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
