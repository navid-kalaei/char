import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { fetchAvatar } from "@/lib/characters/characters";

// The segment is the CARD hash, not a lineage ref — an avatar is part of the
// card, so each version has its own (§10.9: content-addressed byte tier, exempt
// from the short-id currency because the hash IS the identity).
export const GET = withUser(async (
  _req,
  { params }: { params: Promise<{ cardId: string }> },
  _userId
) => {
  const upstream = await fetchAvatar(decodeURIComponent((await params).cardId));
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
});
