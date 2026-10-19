import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { AVATAR_SIZE_PARAM } from "@/lib/api-urls";
import { fetchAvatar, lengthHeader } from "@/lib/characters/characters";
import { parseAvatarSize } from "@/lib/images/blobs";

// The segment is the CARD hash, not a lineage ref — an avatar is part of the
// card, so each version has its own (§10.9: content-addressed byte tier, exempt
// from the short-id currency because the hash IS the identity). `?s=160|400`
// picks a WebP derivative (image-derivatives-webp-2026-10-18.md §3.2); any other
// value, or none, is the PNG master. The authorization is identical per size.
export const GET = withUser(async (
  req,
  { params }: { params: Promise<{ cardId: string }> },
  _userId
) => {
  const size = parseAvatarSize(new URL(req.url).searchParams.get(AVATAR_SIZE_PARAM));
  const avatar = await fetchAvatar(decodeURIComponent((await params).cardId), size);
  if (!avatar) return new NextResponse("not found", { status: 404 });
  // A size was asked for but the derivative does not exist yet (every avatar
  // saved before derivatives shipped, until the backfill), so the MASTER is
  // what this response carries under the derivative's URL.
  const fallback = size !== undefined && !avatar.derived;
  return new NextResponse(avatar.stream, {
    headers: {
      // The type of the object actually served (PNG master or WebP derivative
      // — the store says which; never a guess), and no sniffing, so a card that
      // smuggled non-image bytes past an older import could still never
      // execute in the browser.
      "Content-Type": avatar.contentType,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // Streamed body: announce the length when the store knows it.
      ...lengthHeader(avatar),
      // Immutable: cardId = sha256(card JSON + avatarHash), so a card's avatar
      // bytes can never change under this URL — a re-pick is a new card, a new
      // URL. PRIVATE, like /img's owner branch: this route is gated by withUser,
      // so only the signed-in browser may cache it — a shared cache (Cloudflare
      // included) must never hand a year-old copy to a request with no session.
      // `Vary: Cookie` is belt-and-braces for an intermediary that ignores
      // `private`. (The PUBLIC route is `public` and bounded instead; see there.)
      // The ONE exception is the fallback above: a year-long `immutable` would
      // pin the multi-MB master under the `?s=` URL in that browser until the
      // cardId changes, and the backfill could never reach it (requirement §4.7
      // pitfall 1) — so it gets /img's bounded owner TTL instead.
      "Cache-Control": fallback ? "private, max-age=3600" : "private, max-age=31536000, immutable",
      Vary: "Cookie",
    },
  });
});
