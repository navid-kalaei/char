import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { fetchAvatar, lengthHeader } from "@/lib/characters/characters";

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
      // Streamed body: announce the length when the store knows it.
      ...lengthHeader(upstream),
      // Immutable: cardId = sha256(card JSON + avatarHash), so a card's avatar
      // bytes can never change under this URL — a re-pick is a new card, a new
      // URL. PRIVATE, like /img's owner branch: this route is gated by withUser,
      // so only the signed-in browser may cache it — a shared cache (Cloudflare
      // included) must never hand a year-old copy to a request with no session.
      // `Vary: Cookie` is belt-and-braces for an intermediary that ignores
      // `private`. (The PUBLIC route is `public` and bounded instead; see there.)
      "Cache-Control": "private, max-age=31536000, immutable",
      Vary: "Cookie",
    },
  });
});
